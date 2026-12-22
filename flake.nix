{
  description = "Quodlibet — a private, self-hosted vault for multimodal creative ideas";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
    }:
    let
      # services.quodlibet, defaulting to this flake's build of the package.
      nixosModule =
        { lib, pkgs, ... }:
        {
          imports = [ ./nix/module.nix ];
          services.quodlibet.package =
            lib.mkDefault
              self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        };
    in
    {
      nixosModules.default = nixosModule;
      nixosModules.quodlibet = nixosModule;
      # Adds `pkgs.quodlibet` (built with this flake's pinned nixpkgs).
      overlays.default = final: _prev: {
        quodlibet = self.packages.${final.stdenv.hostPlatform.system}.default;
      };
    }
    // flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
        version = "0.1.0";

        web = pkgs.stdenv.mkDerivation (finalAttrs: {
          pname = "quodlibet-web";
          inherit version;
          src = ./web;
          nativeBuildInputs = [
            pkgs.nodejs_22
            pkgs.pnpm_12
            pkgs.pnpmConfigHook
          ];
          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname version src;
            pnpm = pkgs.pnpm_12;
            fetcherVersion = 5;
            hash = "sha256-QIPWuCI7ZQLTaTso4bmZ7rwWn5fUueuItv8+0cmQKqU=";
          };
          # Type-checking happens in `just check`; here we only bundle.
          buildPhase = ''
            runHook preBuild
            pnpm exec vite build
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            cp -r dist $out
            runHook postInstall
          '';
        });

        quodlibet = pkgs.rustPlatform.buildRustPackage {
          pname = "quodlibet";
          inherit version;
          src = pkgs.lib.fileset.toSource {
            root = ./.;
            fileset = pkgs.lib.fileset.unions [
              ./Cargo.toml
              ./Cargo.lock
              ./crates
            ];
          };
          cargoLock.lockFile = ./Cargo.lock;
          cargoBuildFlags = [ "-p" "ql-server" ];
          # The server embeds the built web UI from ../../web/dist (relative to its crate).
          preBuild = ''
            mkdir -p web
            cp -r ${web} web/dist
          '';
          # SurrealDB's TLS stack links AWS-LC; use nixpkgs' build instead of compiling it.
          nativeBuildInputs = [ pkgs.pkg-config ];
          buildInputs = [
            pkgs.aws-lc
            pkgs.zstd
          ];
          # aws-lc-sys wants one prefix holding both include/ and lib/.
          env.AWS_LC_SYS_SYSTEM_DIR = "${
            pkgs.symlinkJoin {
              name = "aws-lc-merged";
              paths = [
                pkgs.aws-lc.out
                pkgs.aws-lc.dev
              ];
            }
          }";
          meta = {
            description = "A private, self-hosted vault for multimodal creative ideas";
            license = pkgs.lib.licenses.agpl3Plus;
            mainProgram = "quodlibet";
          };
        };
      in
      {
        packages = {
          default = quodlibet;
          inherit quodlibet web;
        };

        checks = pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          nixos = import ./nix/test.nix {
            inherit pkgs;
            module = nixosModule;
          };
        };

        devShells.default = pkgs.mkShell {
          packages = with pkgs; [
            # rust
            cargo
            rustc
            clippy
            rustfmt
            rust-analyzer
            cargo-watch
            # web
            nodejs_22
            pnpm
            biome
            # misc
            just
            pkg-config
            # handy for generating test media fixtures by hand
            ffmpeg-headless
          ];
          RUST_SRC_PATH = "${pkgs.rustPlatform.rustLibSrc}";
          # The npm package ships a generic-linux binary that NixOS can't run.
          BIOME_BINARY = "${pkgs.biome}/bin/biome";
        };

        formatter = pkgs.nixfmt;
      }
    );
}
