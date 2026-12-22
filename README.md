# quodlibet

A private, self-hosted vault for creative ideas — text, images, audio, video, in any mix.

An **idea** is a document: you write, and put images, audio, video or any other file
wherever the cursor is, with the paperclip in the margin, by pasting, or by dropping files.
Ideas have no titles, just their content and a few **tags**. You browse them with Helix-style
keys, and everything saves automatically.

- **Media** can be trimmed, split, cropped, rotated and downscaled in the browser *before* it
  is inserted, so getting a voice memo or a phone video in takes seconds and no other software.
- **Audio** can be recorded right here (`r` on the board, `Space r` in an idea).
- **Other files** are kept as they are, with a download link. Text files show their first
  lines and open in a viewer (click, or `Enter`) to scroll, select and copy.
- Pasting or dropping something on the board starts a new idea with it.
- Deleted ideas stay in the **trash** (`gt`) for 30 days; `u` undoes the last delete.

## Finding ideas

Type in the filter (`f`) on the board or list:

| Filter | Finds ideas |
|---|---|
| `melody` | with "melody" in their text or in a tag (also as part of a word) |
| `#melody` | with exactly that tag |
| `"slow intro"` | with that text (tags don't count) |
| `has:audio` | containing audio; also `has:text`, `has:image`, `has:video`, `has:file` |
| `is:untagged` | without tags |

Combine them with a space or `&` (and), `|` (or), `!` (not) and parentheses:
`#melody !#done (drums | bass)`. `!` binds tightest, then "and", then "or". File names count as
text, and upper and lower case are the same.

## Running it

```sh
nix build            # → result/bin/quodlibet (web UI embedded)
./result/bin/quodlibet user add me         # creates the user and their vault
./result/bin/quodlibet serve               # http://127.0.0.1:7878
```

The **Settings** page (click your name, or press `gs`) is for changing your password, signing
out your other devices, choosing board or list, and export and import.

Configuration comes from `quodlibet.toml` (see `quodlibet.example.toml`), overridden by
`QL_*` environment variables: `QL_DATA_DIR`, `QL_BIND`, `QL_MAX_UPLOAD_BYTES`,
`QL_SECURE_COOKIES` (and `QL_CONFIG` for
the path of the file itself). Everything lives in the data directory:

```
data/db/      SurrealDB (embedded, SurrealKV engine)
data/blobs/   media, content-addressed by BLAKE3 hash
data/tmp/     upload scratch space
```

Back up the whole directory while the server is stopped. While it is running, **Settings →
Export** downloads everything (except the trash) as a ZIP of Markdown files and media, readable
anywhere. The same page imports such a ZIP, here or on another server: it adds the ideas that
aren't there yet, with their dates, tags and files, and changes nothing else. (It reads
`quodlibet.json` in the ZIP, not the Markdown, so edits to those files are not imported.)
The server removes old trash, unreferenced blobs (a week after their last use),
stale temp files and expired sessions every few hours; `quodlibet gc` does the same
on demand. The database allows one process at a time, so CLI commands (`user`, `gc`) need
the server stopped.

Put it behind a TLS-terminating reverse proxy if it's reachable from anywhere but localhost.

### On NixOS

The flake provides a NixOS module (`nixosModules.default`) and an overlay
(`overlays.default`, adding `pkgs.quodlibet`):

```nix
{
  inputs.quodlibet.url = "…";  # wherever you keep this repository

  outputs = { nixpkgs, quodlibet, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      modules = [
        quodlibet.nixosModules.default
        {
          services.quodlibet = {
            enable = true;
            # Created on first start (with its own vault) if it doesn't exist yet.
            # Any file works; agenix/sops secrets are read by systemd as root.
            users.me.initialPasswordFile = "/run/secrets/quodlibet-me";
          };
        }
      ];
    };
  };
}
```

Options: `host` (default `127.0.0.1`), `port` (`7878`), `openFirewall`, `dataDir`
(`/var/lib/quodlibet`), `settings` (`max_upload_bytes`, `secure_cookies`), `users`.
Keep `settings.secure_cookies = true` behind HTTPS; turn it off only to use plain HTTP
from another host, where signing in would otherwise not stick. A reverse proxy needs a
large enough body size for uploads, e.g. with nginx:

```nix
services.nginx.virtualHosts."ideas.example.org" = {
  forceSSL = true;
  enableACME = true;
  locations."/" = {
    proxyPass = "http://127.0.0.1:7878";
    extraConfig = "client_max_body_size 2g;";
  };
};
```

Admin commands run as the service user with `sudo quodlibet-manage …` (e.g.
`user add`, `user passwd`), after `systemctl stop quodlibet`.

## Keyboard

Press `?` in the app for the full list. The essentials:

Ideas open on a **board**: every idea rendered in full, packed in a grid, newest first.
Nothing is cut off: the board is one big wall of complete ideas. `v` switches to a compact
**list** (remembered).

| Board | | List | |
|---|---|---|---|
| `h` `j` `k` `l` | move between cards (`3l`: 3 columns right, same height) | `j` `k` / `5j` | move |
| `gg` `ge` | newest / oldest | `gg` `ge` | first / last |
| `gh` `gl` | leftmost / rightmost column | `C-d` `C-u` | half a page down / up |
| `Enter` `o` | open | `Enter` `l` | open |
| `f` | filter | `f` | filter |
| `n` `r` | new idea / record one | `n` `r` | new idea / record one |
| `dd` `u` | delete idea / undo | `dd` `u` | delete idea / undo |
| `v` | list view | `v` | board view |

Scrolling with the mouse takes the selection along: once it leaves the screen, the nearest
idea still on screen is selected (in an idea, the first or last line that shows).

Ideas open in Helix **normal** mode: a block cursor in the text, motions and selections,
and nothing changes until you edit. Media and files count as one character (one line), so
you move through them like text. New ideas start in insert mode.

| Normal mode | | | |
|---|---|---|---|
| `h` `j` `k` `l` | left, down, up, right (`j`/`k` by screen line) | `i` `a` | insert before / after the selection |
| `w` `e` `b`, `W` `E` `B` | words, WORDs | `o` `O` | new line below / above |
| `gh` `gl`, `gg` `ge` | line start / end, idea start / end | `c` | change (delete and insert) |
| `Ctrl-d` `Ctrl-u` | half page down / up | `d` | delete the selection |
| `x` | select the line (again: extend) | `y` `p` `P` | yank, paste after / before |
| `v` | select mode (motions extend) | `u` `U` | undo / redo |
| `;` | collapse the selection | `Enter` | play / pause media, open a text file, download any other |
| `Space t` | edit tags | `Space D` | delete the idea |
| `Space r` | record audio | | |
| `q` | back to the list | `Esc` | one level out: insert or select → normal, normal → the list |

Counts work everywhere (`3w`, `5j`). Clicking puts the cursor where you click.

The **tags** are the line above the text: a single `k` from the first line moves the
cursor there (`gg` and `5k` don't), `j` goes back down. On it, the same motions and edits
work on the tags (`w`, `b`, `x`, `d`, `c`, `i`, `a`, `I`, `A`…); leaving insert mode saves.
`A` appends after a space, so adding a tag is just `A`, the tag, `Esc` (same in the filter).

The **filter** on the board and list works the same way: `f` puts the cursor in it (where
you left it; straight into insert mode when it's empty), and `Esc` from its normal mode
goes back to the ideas. Coming back from an idea returns to the same filter, scroll position and selection.

While writing, markdown shortcuts work as you type (`# `, `- `, `1. `, `> `, `**bold**`,
`*italic*`, `` `code` ``), plus `Ctrl-B` / `Ctrl-I`.

In the media editors: `Space` play, `[` / `]` set start / end at the playhead, `s` split
(audio), `Ctrl-Enter` insert.

## Development

See [CLAUDE.md](CLAUDE.md) for the architecture. In short:

```sh
nix develop
just user-add me
just dev         # API on :7878 (auto-rebuild) + Vite on :5173 → open http://localhost:5173
just check       # fmt, clippy, all tests, lint, typecheck, API type drift
just seed me     # ~150 example ideas (images, audio, video, files) into a running server
just seed-remove me   # moves them to the trash (they are all tagged `example`)
just gen-api     # after changing any API type in Rust
```

## License

AGPL-3.0-or-later
