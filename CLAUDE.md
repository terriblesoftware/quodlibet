# Quodlibet — working notes

Private, self-hosted vault for multimodal creative ideas. Single user in practice, but the
data model is multi-user with vaults as a separate entity. Keep it small and specific to one
workflow; prefer designs that leave doors open over features.

## Toolchain

NixOS. Nothing is installed globally: always run tools through `nix develop -c …` (or inside
`nix develop`). `just` lists the tasks; `just check` is the gate (fmt, clippy -D warnings,
cargo tests, biome, tsc, vitest, OpenAPI drift).

- Biome's npm binary can't run on NixOS; the devshell sets `BIOME_BINARY` to nixpkgs' biome.
  Keep the npm `@biomejs/biome` version on the same minor as nixpkgs'.
- The system Chromium breaks inside the devshell (glibc mismatch). For browser automation,
  run node from the store path with a clean `env -i`.
- NixOS: `nix/module.nix` (`services.quodlibet`, exported as `nixosModules.default` with the
  flake's package as default) and `nix/test.nix`, a VM test in `checks` (`just nixos-test`;
  run it after touching the module, the CLI or the config). Initial users are provisioned in
  `ExecStartPre` via `user add --if-missing --password-file` (systemd `LoadCredential`).
  The embedded DB is single-process: the CLI can't run next to the server, so the server
  does GC itself (`maintenance` in `main.rs`).
- `flake.nix` packages: `web` (pnpm; update `pnpmDeps.hash` whenever `pnpm-lock.yaml`
  changes, the build prints the new hash) and `quodlibet` (default; embeds `web`).

## Layout

- `crates/ql-core` — pure domain, no IO: validated ids (ULID newtypes, `BlobHash`), `TagName`,
  `BlockContent` (tagged enum), `Layout` (tagged enum, currently only `sequence`),
  query parser (`query.rs`: words (text or part of a tag), exact `#tag`s, quoted text and
  `has:`/`is:` properties, spans in UTF-16 units). Feature `surreal` implements
  `SurrealValue` so these types are stored directly.
- `crates/ql-server` — axum + embedded SurrealDB 4 (SurrealKV on disk, `kv-mem` in tests).
  - `access.rs`: `Authenticated` / `VaultAccess` capability tokens (private constructors).
    **Every vault-scoped repo function takes `&VaultAccess` and binds `$vault`.**
  - Ideas have no title (dropped in migration 0002). `rev` counts content changes only;
    tags don't bump it.
  - `repo/ideas.rs`: content changes only through `set_content` (blocks and layout together),
    with optimistic concurrency — one transaction guarded by `WHERE rev = $rev` (THROW
    `ql:conflict` → retry). Storage-level `TransactionConflict`
    is retried too. The invariant: `idea.layout` places exactly the idea's blocks.
  - Blocks are only read through `read` in `repo/ideas.rs`: layout and blocks in one statement,
    or a save in between scrambles the order.
  - `repo/blobs.rs` + `blobstore.rs`: content-addressed files shared across vaults; per-vault
    `blob` records keyed `[vault, hash]`. Only the sweep deletes blobs, 7 days after they were
    uploaded or last dereferenced (undo in an open editor can bring media back after its
    removal was saved). Checking references and committing them happens under `BlobStore::lock`,
    like the sweep.
  - Trash: `DELETE` sets `idea.deleted_at` (every idea query must exclude it); purged after 30
    days by `purge_old_trash`. Ideas without content are deleted for good. `DELETE ?rev=` refuses
    if the idea changed (used when leaving a blank idea).
  - `repo/export.rs`: the vault as a streamed ZIP (Markdown plus files), stored uncompressed.
    `repo/import.rs` reads its `quodlibet.json` (`Manifest`), not the Markdown. Keep the pair
    lossless: anything new in an idea or block goes in the manifest, and a change old versions
    can't read bumps `FORMAT_VERSION` (keep importing older ones). Ideas keep their ids, which
    makes an import repeatable; an id taken in another vault gets a derived one.
  - Responses are gzipped except blobs and the export (`api::router`: mind the layer order).
  - Sessions last 30 days from their last use (`GET /me` renews them, at most daily).
  - `migrations/*.surql`: append-only. Never edit an applied migration.
  - `model.rs` is the HTTP contract; `api/` handlers carry `#[utoipa::path]`.
  - The server never transforms media; it validates MIME against magic bytes.
- `web/` — Solid 1.9 + strict TS + XState v5 + TanStack Query. (Solid 2 exists but its
  ecosystem — vite-plugin-solid, solid-query, @xstate/solid — still targets 1.x.)
  - `src/api/schema.d.ts` is generated (`just gen-api`) with **branded id types**;
    `src/api/client.ts` is a small typed client over `paths` (openapi-fetch was dropped
    because its response mapping destroys branded types).
  - Keys follow **Helix**, not vim: count first (`5j`), `gg` start, `ge` end (no `G`).
  - `src/keymap/`: one binding table (`bindings.ts`, must stay prefix-free per context — a
    test enforces it), a pure sequence resolver (counts, `gg`, `dd`), and a scope stack.
    Keys in text fields are ignored; dialogs push the `modal` or `confirm` scope. The window
    listener is installed once and never removed: Solid runs `onCleanup` without `onMount` for
    a component created and disposed in one update, so mount/cleanup counting breaks.
  - Idea page is modal (`machines/idea.ts`): Helix **normal**/**select** and **insert**.
    `editor/helix/model.ts` flattens the doc into characters (text code points, an `eol`
    per textblock, one `atom` per media block); selections are (anchor, head) char indices
    and all motions are pure functions there (tested). `editor/helix/plugin.ts` keeps the
    selection as doc positions (mapped through edits), draws it as decorations, and runs
    commands; `j/k` are visual-line moves measured with `coordsAtPos`. Normal mode is
    `editable: false`, so keys reach the app keymap (`idea` context). `Esc` steps out one level (select → normal → list); `q` leaves, `Space t`
    tags, `Space D` deletes. New/empty ideas start in insert. Inserted media always leaves
    the cursor in a text line below it (`insertTopLevel`).
    Media identity: `docToBlocks` trusts a node's `blockId` only if the last saved version had
    it, and the `distinctMedia` plugin gives copies their own `localKey`.
    Not yet: `f`/`t` find-char motions, multiple selections, named registers.
  - `src/editor/`: the idea page is one ProseMirror document. `schema.ts` is CommonMark
    (no inline images) plus top-level-only `media` and `pending` atoms (group `toplevel`;
    don't name a group like a node: content expressions resolve node names first).
    `markdown.ts` reads and writes the text blocks; what it writes must read back as the same
    document (`roundtrip.test.ts` tries thousands of random ones). `convert.ts` maps doc ⇄ blocks: each run of text → one markdown text block, each media
    node → one block. Saving is `PUT .../content` with the full block list and `base_rev`;
    `machines/autosave.ts` debounces it, stops on `409 conflict`, and waits for the next edit
    when the server refuses the content for good (`rejected`). Every way out of the page goes
    through `useBeforeLeave` in `IdeaPage.tsx`, which saves first, keeps both versions of a
    conflict, and asks before losing anything. The page opens in the same frame with
    the copy that is already cached (`cachedIdea`: no blank page, no spinner) and swaps in the
    server's version only if that is newer and the page is still `untouched`. After that no
    refetch or error may unmount it (a 401 shows the sign-in form on top, `session.tsx`). Media nodes get their
    server id after the first save via a client-only `localKey`. Invariant (plugin
    `trailingParagraph`): the doc always ends in a paragraph; clicking below the last
    element puts the cursor there. Empty text is never saved, so it costs nothing.
  - `src/features/browse/`: Board (default) and List share `cursor.tsx` (browse machine,
    delete confirmation). The board is a JS masonry (`masonry.ts`, pure): shortest column
    first, so the position of card i depends only on cards 0..=i (appending never moves
    placed cards). One shared ResizeObserver measures cards; they are absolutely positioned.
    Every idea is loaded right away (`useIdeaPages`: a small first page, then the rest); `ge` or
    `80gg` before that is done waits for the pages it needs (`moveBy` in `cursor.tsx`). What is
    fetched per block (waveforms, file previews) waits until it's near the screen, so its place
    must be reserved from the start: nothing may change a card's height when it arrives.
    Coming back to the board, card heights are remembered (`remembered` in `BoardView.tsx`):
    the layout is complete at once, cards on screen render first and the others when idle.
    Cards always show the whole idea (no preview/cropping mode, by choice). Its `h/j/k/l` use
    `machines/spatial.ts` on live card rects (`gh`/`gl`: the outer columns); a count on `h`/`l` jumps that many columns
    directly and picks the card closest (vertically, unbiased) to a goal height: the
    starting card's center, kept across consecutive `h`/`l`, so `5l 5h` returns home.
    Manual scrolling clamps the selection to what's on screen (`clampToView` in spatial.ts,
    wired in `cursor.tsx`; the idea's cursor via `EditorHandle.clampCursor`). A clamp must
    never scroll: `fromScroll()` makes the scroll-into-view effects skip that change. Those
    effects track the selected index only (`on(...)`): cards change height while scrolling
    (lazy images, previews), and reacting to layout would yank the page back. Data from `GET .../ideas/full`.
  - `src/machines/`: page machines emit effects (`actor.on(...)`) instead of performing
    them; targets are ids, never indices.
  - `src/features/capture/`: one XState actor per captured file
    (probe → edit → render → upload → create, retry resumes at the failed step). "create"
    hands the contents to the editor, which swaps the `pending` placeholder for media nodes.
    `pipeline.ts` (Mediabunny/WebCodecs, canvas) is lazy-loaded; `types.ts` is the light part. Wide images
    get a `thumb` for the board (`<Media compact>`); older images don't have one.
    `Recorder.tsx` records a file that then goes through the same flow. Recording has
    no key on purpose: only the microphone button starts it.
  - Files dropped or pasted outside the editor's insert mode: `ui/fileDrop.ts`. The files a
    new idea starts with are handed from the board to the idea page in `features/idea/handoff.ts`.
  - Lists hold every idea, so refetching them is slow: a change to an idea is written into the
    cached lists first (`patchLists` in `api/queries.ts`) and the refresh follows.
  - Failed mutations show a toast (`mutationCache` in `App.tsx`) unless their `meta` says
    `showsOwnErrors`.

## Conventions

- After changing any API type in Rust: `just gen-api` and commit `web/src/api/schema.d.ts`.
- Errors: one `Error` enum server-side → typed `ErrorBody { code, message, span? }`.
  Resources outside the caller's vaults are always 404, never 403.
- `ui/helixLine/`: Helix normal/select/insert over one line of text (the filter box and the
  tags line). `line.ts` is pure (tested) and reuses the editor's motions; `HelixLine.tsx`
  owns the keyboard (`line` key scope) only while `active` and not inserting, and hands
  `j`/`k`/`Esc` to its parent. The tags line sits above the text (`tags` state in
  `machines/idea.ts`): only a single `k` from line 0 reaches it.
- Phones: `(max-width: 40rem)` in `styles.css` is about width, `(hover: none)` about fingers
  (44px targets, `.touch-only` / `.keyboard-only`). Everything essential must work without a
  keyboard: tapping text in normal mode starts writing there, and the idea bar has Delete.
- Returning from an idea: `navigate(-1)` (keeps `?q=`), and `useBrowseCursor` restores the
  remembered scroll position once the view is laid out (history scroll restoration is off).
- Media players are scarce (browsers cap them per page; the board renders every idea): audio
  creates its `Audio` only on first play, and every player is released on unmount.
- Blocks: text, image, audio, video, and `file` (any bytes, uploaded as
  `application/octet-stream`; name/type live in the block; `?download=<name>` on the blob
  URL sends `Content-Disposition`). Media the browser can't decode is captured as a file.
  Text files show a fixed 6-line preview (first 4 KiB, never expands); the whole text (up to
  4 MiB) opens in `features/media/TextViewer.tsx`, a portal modal with the `viewer` key scope.
- Settings page (`/settings`, `gs`): change password (`POST /auth/password`, keeps this
  session, ends the others; a wrong current password is 422 `invalid_credentials`, never 401,
  because the client treats 401 as signed out) and `DELETE /auth/sessions` (sign out others).
- `scripts/seed.mjs` (`just seed <user>`): generates example ideas through the API; everything
  it creates is tagged `example` (`just seed-remove <user>`).
- Tests: `crates/ql-server/tests/api.rs` drives the real router; add a case there for any
  new endpoint, including a cross-vault isolation check.
