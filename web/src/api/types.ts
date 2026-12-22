// Friendly names for the generated API types, plus the few validated constructors that turn
// user input into branded values. The server re-validates everything.
import type { components } from "./schema";

type S = components["schemas"];

export type Idea = S["Idea"];
export type IdeaSummary = S["IdeaSummary"];
export type IdeaPage = S["IdeaPage"];
export type FullIdeaPage = S["FullIdeaPage"];
export type Block = S["Block"];
export type BlockContent = S["BlockContent"];
export type ContentBlock = S["ContentBlock"];
export type TrashedIdea = S["TrashedIdea"];
export type BlockKind = S["BlockKind"];
export type Layout = S["Layout"];
export type TagCount = S["TagCount"];
export type Blob = S["Blob"];
export type Me = S["Me"];
export type VaultInfo = S["VaultInfo"];
export type ErrorBody = S["ErrorBody"];
export type ErrorCode = S["ErrorCode"];
export type Span = S["Span"];

export type ImportReport = S["ImportReport"];
export type UserId = S["UserId"];
export type VaultId = S["VaultId"];
export type IdeaId = S["IdeaId"];
export type BlockId = S["BlockId"];
export type BlobHash = S["BlobHash"];
export type TagName = S["TagName"];

export type ContentOf<K extends BlockKind> = Extract<BlockContent, { kind: K }>;

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Parses an idea id from untrusted input (e.g. a URL segment). */
export function parseIdeaId(raw: string): IdeaId | null {
  return ULID.test(raw) ? (raw as IdeaId) : null;
}

const TAG_CHARS = /^[\p{L}\p{N}\-_./:]+$/u;
export const MAX_TAG_LEN = 64;

/** Words with a meaning in the filter (`has:audio`), see `TagName::is_reserved`. */
const RESERVED = /^(has|is):/;

/** Mirrors `ql_core::tag::TagName`: trimmed, lowercased, restricted charset, 1..=64 chars. */
export function parseTagName(raw: string): TagName | null {
  const t = raw.trim().toLowerCase();
  if (t.length === 0 || [...t].length > MAX_TAG_LEN || !TAG_CHARS.test(t)) return null;
  if (RESERVED.test(t)) return null;
  return t as TagName;
}
