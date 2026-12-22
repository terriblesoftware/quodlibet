# Run `nix develop` first (or use direnv) to get the toolchain.

set shell := ["bash", "-euo", "pipefail", "-c"]

data_dir := env("QL_DATA_DIR", "data")

default:
    @just --list

# Run the API server (rebuilding on change) and the Vite dev server together.
dev:
    #!/usr/bin/env bash
    set -euo pipefail
    trap 'kill 0' EXIT
    QL_DATA_DIR={{data_dir}} cargo watch -q -w crates -x 'run -p ql-server -- serve' &
    (cd web && pnpm dev) &
    wait

# Create a user (and their vault) in the dev database.
user-add name:
    QL_DATA_DIR={{data_dir}} cargo run -q -p ql-server -- user add {{name}}

# Fill a running server's vault with ~150 example ideas (asks for the password).
# Extra flags go to scripts/seed.mjs, e.g. `just seed me --count 300`.
seed username *flags:
    node scripts/seed.mjs {{username}} {{flags}}

# Move every idea tagged `example` to the trash (what `just seed` created).
seed-remove username *flags:
    node scripts/seed.mjs {{username}} --remove {{flags}}

# Regenerate the OpenAPI document and the TypeScript client types from the Rust code.
gen-api:
    mkdir -p target
    cargo run -q -p ql-server -- openapi > target/openapi.json
    cd web && pnpm -s gen-api

# Fail if the committed TypeScript API types are stale.
check-api: gen-api
    git diff --exit-code -- web/src/api/schema.d.ts || (echo "web/src/api/schema.d.ts is stale: run 'just gen-api'" && exit 1)

# Everything CI should run.
check: check-api
    cargo fmt --all --check
    cargo clippy --workspace --all-targets -- -D warnings
    cargo test --workspace
    cd web && pnpm -s biome check . && pnpm -s tsc --noEmit && pnpm -s vitest run

fmt:
    cargo fmt --all
    cd web && pnpm -s biome check --write .

# Production build: the web UI is embedded into the release binary.
build:
    cd web && pnpm install --frozen-lockfile && pnpm -s build
    cargo build --release -p ql-server
    @echo "→ target/release/quodlibet"

# Boot a NixOS VM with services.quodlibet and check it end to end (needs KVM).
nixos-test:
    nix build .#checks.x86_64-linux.nixos -L
