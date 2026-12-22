// A small, fully typed HTTP client over the generated OpenAPI `paths`.
//
// (openapi-fetch was tried first, but its response mapping turns branded ids like
// `string & { __brand: "IdeaId" }` into object types; this client keeps types exact.)
import type { paths } from "./schema";
import type { ErrorBody, ErrorCode } from "./types";

type HttpMethod = "get" | "post" | "put" | "delete";

/** Paths that support method `M`. */
export type PathsFor<M extends HttpMethod> = {
  [P in keyof paths]: paths[P][M] extends undefined ? never : P;
}[keyof paths];

type Operation<P extends keyof paths, M extends HttpMethod> = NonNullable<paths[P][M]>;

type ParamsOf<O> = O extends { parameters: infer X } ? X : object;
type PathOf<O> = ParamsOf<O> extends { path: infer X } ? X : never;
type QueryOf<O> = ParamsOf<O> extends { query?: infer Q } ? Q : never;
type BodyOf<O> = O extends { requestBody: { content: { "application/json": infer B } } }
  ? B
  : never;

/** Request options: exactly the path params, query and JSON body the operation declares. */
export type RequestInit<O> = ([PathOf<O>] extends [never] ? object : { path: PathOf<O> }) &
  ([QueryOf<O>] extends [never] ? object : { query?: QueryOf<O> }) &
  ([BodyOf<O>] extends [never] ? object : { body: BodyOf<O> });

/** The JSON body of the operation's success response, or `void` for 204. */
export type Success<O> = O extends { responses: infer R }
  ? R extends { 200: { content: { "application/json": infer T } } }
    ? T
    : R extends { 201: { content: { "application/json": infer T } } }
      ? T
      : undefined
  : never;

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "unauthenticated",
  "invalid_credentials",
  "not_found",
  "invalid_input",
  "invalid_query",
  "conflict",
  "payload_too_large",
  "unsupported_media_type",
  "internal",
]);

/** A non-2xx API response, carrying the server's typed error body. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(body.message);
    this.name = "ApiError";
  }

  is(code: ErrorCode): boolean {
    return this.body.code === code;
  }

  /** Whether the same request can't succeed later either (unlike a 401, 408, 429 or 5xx). */
  get permanent(): boolean {
    return this.status < 500 && ![401, 408, 429].includes(this.status);
  }
}

/** Builds an ErrorBody from whatever a failed response carried (proxies may send HTML). */
export function toErrorBody(raw: unknown, status: number): ErrorBody {
  if (typeof raw === "object" && raw !== null) {
    const r = raw as Record<string, unknown>;
    const code = r["code"];
    const message = r["message"];
    if (typeof code === "string" && ERROR_CODES.has(code) && typeof message === "string") {
      return raw as ErrorBody;
    }
  }
  return { code: "internal", message: `request failed with status ${status}` };
}

type Listener = () => void;
const unauthenticatedListeners = new Set<Listener>();

/** Called whenever a request comes back 401, so the session can drop to the login screen. */
export function onUnauthenticated(listener: Listener): () => void {
  unauthenticatedListeners.add(listener);
  return () => unauthenticatedListeners.delete(listener);
}

/** Tells the session about a 401 (requests that don't go through `http` call this too). */
export function reportStatus(status: number) {
  if (status === 401) for (const l of unauthenticatedListeners) l();
}

type LooseInit = { path?: Record<string, string>; query?: Record<string, unknown>; body?: unknown };

async function request<M extends HttpMethod, P extends PathsFor<M>>(
  method: M,
  path: P,
  init: RequestInit<Operation<P, M>>,
  signal?: AbortSignal,
): Promise<Success<Operation<P, M>>> {
  const { path: params, query, body } = init as LooseInit;
  let url = (path as string).replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params?.[name];
    if (v === undefined) throw new Error(`missing path parameter ${name}`);
    return encodeURIComponent(v);
  });
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const res = await fetch(url, {
    method: method.toUpperCase(),
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
    signal: signal ?? null,
  });

  if (!url.endsWith("/auth/login")) reportStatus(res.status);
  if (!res.ok) {
    const raw: unknown = await res.json().catch(() => null);
    throw new ApiError(res.status, toErrorBody(raw, res.status));
  }
  if (res.status === 204) return undefined as Success<Operation<P, M>>;
  return (await res.json()) as Success<Operation<P, M>>;
}

export const http = {
  get: <P extends PathsFor<"get">>(
    p: P,
    init: RequestInit<Operation<P, "get">>,
    signal?: AbortSignal,
  ) => request("get", p, init, signal),
  post: <P extends PathsFor<"post">>(p: P, init: RequestInit<Operation<P, "post">>) =>
    request("post", p, init),
  put: <P extends PathsFor<"put">>(p: P, init: RequestInit<Operation<P, "put">>) =>
    request("put", p, init),
  delete: <P extends PathsFor<"delete">>(p: P, init: RequestInit<Operation<P, "delete">>) =>
    request("delete", p, init),
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.body.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
