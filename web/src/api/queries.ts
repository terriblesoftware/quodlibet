// Server state: query keys, queries, and mutations that keep the cache coherent.
//
// Every idea mutation returns the full updated Idea, which is written straight into the
// cache and the lists; lists and tag counts are then refreshed. Nothing is shown as changed
// before the server has confirmed it. Failed mutations are reported by the query client (see App.tsx).
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/solid-query";
import { createContext, useContext } from "solid-js";
import { ApiError, http } from "./client";
import type {
  BlockContent,
  ContentBlock,
  FullIdeaPage,
  Idea,
  IdeaId,
  IdeaPage,
  IdeaSummary,
  TagName,
  VaultId,
} from "./types";
import { importArchive } from "./upload";

export const keys = {
  me: ["me"] as const,
  vault: (v: VaultId) => ["vault", v] as const,
  ideaLists: (v: VaultId) => ["vault", v, "ideas", "list"] as const,
  /** Compact rows, for the list. */
  summaries: (v: VaultId) => ["vault", v, "ideas", "list", "summaries"] as const,
  /** Whole ideas, for the board. */
  boards: (v: VaultId) => ["vault", v, "ideas", "list", "boards"] as const,
  idea: (v: VaultId, id: IdeaId) => ["vault", v, "ideas", "one", id] as const,
  trash: (v: VaultId) => ["vault", v, "trash"] as const,
  tags: (v: VaultId) => ["vault", v, "tags"] as const,
};

export const VaultContext = createContext<VaultId>();

export function useVault(): VaultId {
  const v = useContext(VaultContext);
  if (v === undefined) throw new Error("useVault() outside of a vault");
  return v;
}

/**
 * Lists are loaded completely (see `useIdeaPages`): a small first page, to have something to
 * show at once, then the rest in as few requests as the server allows.
 */
const pageSize = (cursor: IdeaId | null) => (cursor === null ? 30 : 200);

/** Lists follow this client's own changes at once; this is about changes made elsewhere. */
const LIST_STALE_MS = 60_000;

export function useIdeaList(q: () => string) {
  const vault = useVault();
  return useInfiniteQuery(() => ({
    queryKey: [...keys.summaries(vault), q()] as const,
    queryFn: ({ pageParam, signal }) =>
      http.get(
        "/api/v1/vaults/{vault}/ideas",
        {
          path: { vault },
          query: {
            q: q(),
            limit: pageSize(pageParam),
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        },
        signal,
      ),
    initialPageParam: null as IdeaId | null,
    getNextPageParam: (last: IdeaPage) => last.next_cursor ?? null,
    // An invalid query should surface immediately, not after retries.
    retry: false,
    placeholderData: (prev) => prev,
    staleTime: LIST_STALE_MS,
  }));
}

/** Ideas with all their content, for the board. */
export function useFullIdeaList(q: () => string) {
  const vault = useVault();
  return useInfiniteQuery(() => ({
    queryKey: [...keys.boards(vault), q()] as const,
    queryFn: ({ pageParam, signal }) =>
      http.get(
        "/api/v1/vaults/{vault}/ideas/full",
        {
          path: { vault },
          query: {
            q: q(),
            limit: pageSize(pageParam),
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        },
        signal,
      ),
    initialPageParam: null as IdeaId | null,
    getNextPageParam: (last: FullIdeaPage) => last.next_cursor ?? null,
    retry: false,
    placeholderData: (prev) => prev,
    staleTime: LIST_STALE_MS,
  }));
}

const ideaQuery = (vault: VaultId, id: IdeaId) => ({
  queryKey: keys.idea(vault, id),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    http.get("/api/v1/vaults/{vault}/ideas/{idea}", { path: { vault, idea: id } }, signal),
});

/** One idea, always fetched anew when it is opened: editing a stale copy would conflict. */
export function useIdea(id: () => IdeaId) {
  const vault = useVault();
  return useQuery(() => ({
    ...ideaQuery(vault, id()),
    refetchOnMount: "always" as const,
    // The editor owns the content once it is open.
    refetchOnWindowFocus: false,
  }));
}

/** Fetches an idea that is likely to be opened next, so that it opens at once. */
export function prefetchIdea(qc: QueryClient, vault: VaultId, id: IdeaId) {
  void qc.prefetchQuery({ ...ideaQuery(vault, id), staleTime: LIST_STALE_MS, retry: false });
}

/** Whether `a` is a later version than `b` (`rev` doesn't count changes of the tags). */
export function isNewer(a: Idea, b: Idea): boolean {
  if (a.rev !== b.rev) return a.rev > b.rev;
  return Date.parse(a.updated_at) > Date.parse(b.updated_at);
}

/** The latest version of an idea that is already here, from having opened it or from a board. */
export function cachedIdea(qc: QueryClient, vault: VaultId, id: IdeaId): Idea | null {
  let best = qc.getQueryData<Idea>(keys.idea(vault, id)) ?? null;
  const boards = qc.getQueriesData<InfiniteData<FullIdeaPage>>({ queryKey: keys.boards(vault) });
  for (const [, data] of boards) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((i) => i.id === id);
      if (found && (!best || isNewer(found, best))) best = found;
    }
  }
  return best;
}

export function useTags() {
  const vault = useVault();
  return useQuery(() => ({
    queryKey: keys.tags(vault),
    queryFn: ({ signal }) => http.get("/api/v1/vaults/{vault}/tags", { path: { vault } }, signal),
    staleTime: 30_000,
  }));
}

function invalidateLists(qc: QueryClient, vault: VaultId) {
  void qc.invalidateQueries({ queryKey: keys.ideaLists(vault) });
  void qc.invalidateQueries({ queryKey: keys.tags(vault) });
}

type Paged<T> = InfiniteData<{ items: T[]; next_cursor?: IdeaId | null }>;

/**
 * Puts an idea into the pages of a list (newest first), or takes it out (null). Lists hold every
 * idea, so refreshing one takes a while: changes made here must not wait for that. An idea that
 * a list doesn't have is only added if the list is unfiltered; the refresh decides about others.
 */
function patchPages<T extends { id: IdeaId }>(
  data: Paged<T>,
  id: IdeaId,
  item: T | null,
  unfiltered: boolean,
): Paged<T> {
  const mapItems = (change: (items: T[], page: number) => T[]) => ({
    ...data,
    pages: data.pages.map((p, n) => ({ ...p, items: change(p.items, n) })),
  });
  if (item === null) return mapItems((items) => items.filter((i) => i.id !== id));
  if (data.pages.some((p) => p.items.some((i) => i.id === id))) {
    return mapItems((items) => items.map((i) => (i.id === id ? item : i)));
  }
  if (!unfiltered) return data;
  // Ids sort by age. Past the last loaded idea it only belongs if there are no more to load.
  let page = data.pages.findIndex((p) => p.items.some((i) => i.id < id));
  if (page < 0 && data.pages.at(-1)?.next_cursor == null) page = data.pages.length - 1;
  return mapItems((items, n) => {
    if (n !== page) return items;
    const at = items.findIndex((i) => i.id < id);
    return at < 0 ? [...items, item] : [...items.slice(0, at), item, ...items.slice(at)];
  });
}

/** What the list shows of an idea (the server's own excerpt replaces this one soon). */
function summarize(idea: Idea): IdeaSummary {
  const text = idea.blocks.map((b) => (b.content.kind === "text" ? b.content.markdown : ""));
  const excerpt = text
    .find(Boolean)
    ?.replace(/[#*_`>[\]()\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  const { id, tags, created_at, updated_at } = idea;
  const kinds = idea.blocks.map((b) => b.content.kind);
  return { id, tags, kinds, excerpt: excerpt || null, created_at, updated_at };
}

/** Changes one idea in every list, right away. The caller refreshes them if needed. */
function patchLists(qc: QueryClient, vault: VaultId, id: IdeaId, idea: Idea | null) {
  const patch = <T extends { id: IdeaId }>(root: readonly unknown[], item: T | null) => {
    for (const { queryKey, state } of qc.getQueryCache().findAll({ queryKey: root })) {
      const data = state.data as Paged<T> | undefined;
      if (!data) continue;
      const next = patchPages(data, id, item, queryKey.at(-1) === "");
      qc.setQueryData(queryKey, next, { updatedAt: state.dataUpdatedAt });
    }
  };
  patch(keys.boards(vault), idea);
  patch(keys.summaries(vault), idea && summarize(idea));
}

/** Writes a fresh idea into the cache and refreshes everything derived from it. */
export function settleIdea(qc: QueryClient, vault: VaultId, idea: Idea) {
  qc.setQueryData(keys.idea(vault, idea.id), idea);
  patchLists(qc, vault, idea.id, idea);
  invalidateLists(qc, vault);
}

/**
 * After saving content (often, while typing). The idea's place on a board doesn't change, so
 * boards that have it are updated directly: returning from an idea doesn't load every page of
 * the board again. The others (a new idea, or a filter it may match now) are refreshed.
 */
export function settleContent(qc: QueryClient, vault: VaultId, idea: Idea) {
  qc.setQueryData(keys.idea(vault, idea.id), idea);
  // Writing data marks it as fresh, which must not hide that a refresh was due (or that one is
  // under way, which may have read the idea before this save).
  const due = qc
    .getQueryCache()
    .findAll({ queryKey: keys.boards(vault) })
    .filter(({ state: { data, isInvalidated, fetchStatus } }) => {
      const pages = (data as Paged<Idea> | undefined)?.pages ?? [];
      const present = pages.some((p) => p.items.some((i) => i.id === idea.id));
      return !present || isInvalidated || fetchStatus !== "idle";
    });
  patchLists(qc, vault, idea.id, idea);
  for (const { queryKey } of due) void qc.invalidateQueries({ queryKey, exact: true });
  void qc.invalidateQueries({ queryKey: keys.summaries(vault) });
}

export function useSetTags(id: () => IdeaId) {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (tags: TagName[]) =>
      http.put("/api/v1/vaults/{vault}/ideas/{idea}/tags", {
        path: { vault, idea: id() },
        body: { tags },
      }),
    onSuccess: (idea: Idea) => settleIdea(qc, vault, idea),
  }));
}

/** Saves an idea's whole content. Not a mutation hook: autosave drives it directly. */
export function saveContent(
  vault: VaultId,
  idea: IdeaId,
  baseRev: number,
  blocks: ContentBlock[],
): Promise<Idea> {
  return http.put("/api/v1/vaults/{vault}/ideas/{idea}/content", {
    path: { vault, idea },
    body: { base_rev: baseRev, blocks },
  });
}

export function useCreateIdea() {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (body: { tags?: TagName[]; blocks?: BlockContent[] }) =>
      http.post("/api/v1/vaults/{vault}/ideas", { path: { vault }, body }),
    onSuccess: (idea: Idea) => settleIdea(qc, vault, idea),
  }));
}

export function useDeleteIdea() {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (idea: IdeaId) =>
      http.delete("/api/v1/vaults/{vault}/ideas/{idea}", { path: { vault, idea } }),
    onSuccess: (_: unknown, idea: IdeaId) => {
      qc.removeQueries({ queryKey: keys.idea(vault, idea) });
      patchLists(qc, vault, idea, null);
      invalidateLists(qc, vault);
      void qc.invalidateQueries({ queryKey: keys.trash(vault) });
    },
  }));
}

/**
 * Deletes an idea that was left blank, unless it is not blank anymore: another tab or device
 * may have written in it since revision `rev`.
 */
export async function deleteBlankIdea(qc: QueryClient, vault: VaultId, idea: IdeaId, rev: number) {
  try {
    await http.delete("/api/v1/vaults/{vault}/ideas/{idea}", {
      path: { vault, idea },
      query: { rev },
    });
  } catch (e) {
    // Changed or deleted elsewhere: either way there is nothing left to do here.
    if (!(e instanceof ApiError && (e.is("conflict") || e.is("not_found")))) throw e;
  }
  qc.removeQueries({ queryKey: keys.idea(vault, idea) });
  patchLists(qc, vault, idea, null);
  invalidateLists(qc, vault);
}

export function useTrash() {
  const vault = useVault();
  return useQuery(() => ({
    queryKey: keys.trash(vault),
    queryFn: ({ signal }) => http.get("/api/v1/vaults/{vault}/trash", { path: { vault } }, signal),
  }));
}

export function useRestoreIdea() {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (idea: IdeaId) =>
      http.post("/api/v1/vaults/{vault}/trash/{idea}/restore", { path: { vault, idea } }),
    onSuccess: (idea: Idea) => {
      settleIdea(qc, vault, idea);
      void qc.invalidateQueries({ queryKey: keys.trash(vault) });
    },
  }));
}

export function useEmptyTrash() {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: () => http.delete("/api/v1/vaults/{vault}/trash", { path: { vault } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.trash(vault) }),
  }));
}

export function useImport(onProgress: (loaded: number, total: number) => void) {
  const vault = useVault();
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (archive: File) =>
      importArchive(vault, archive, { onProgress: (p) => onProgress(p.loaded, p.total) }),
    // Also after an error: what was added before it stays.
    onSettled: () => qc.invalidateQueries({ queryKey: keys.vault(vault) }),
  }));
}
