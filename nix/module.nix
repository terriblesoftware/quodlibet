# NixOS module: services.quodlibet.
#
# The flake's `nixosModules.default` imports this and points `package` at the flake's build.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.quodlibet;
  toml = pkgs.formats.toml { };

  # IPv6 literals need brackets in a socket address.
  bindHost = if lib.hasInfix ":" cfg.host then "[${cfg.host}]" else cfg.host;
  configFile = toml.generate "quodlibet.toml" (
    cfg.settings
    // {
      data_dir = cfg.dataDir;
      bind = "${bindHost}:${toString cfg.port}";
    }
  );

  # The admin CLI, run as the service user against the service's config. The database
  # allows one process at a time, so most commands need the service stopped (it says so).
  manage = pkgs.writeShellScriptBin "quodlibet-manage" ''
    set -eu
    if [ "$(id -u)" -eq 0 ]; then
      exec ${pkgs.util-linux}/bin/runuser -u ${cfg.user} -- \
        ${lib.getExe cfg.package} --config ${configFile} "$@"
    fi
    if [ "$(id -un)" != ${lib.escapeShellArg cfg.user} ]; then
      echo "quodlibet-manage: run it as root (sudo quodlibet-manage …) or as ${cfg.user}" >&2
      exit 1
    fi
    exec ${lib.getExe cfg.package} --config ${configFile} "$@"
  '';

  # Credential names must be plain; usernames are validated by the server anyway.
  credName = name: "user-${name}";
  provision = pkgs.writeShellScript "quodlibet-provision" ''
    set -eu
    ${lib.concatMapStringsSep "\n" (name: ''
      ${lib.getExe cfg.package} --config ${configFile} user add ${lib.escapeShellArg name} \
        --if-missing --password-file "$CREDENTIALS_DIRECTORY/${credName name}"
    '') (lib.attrNames cfg.users)}
  '';

  defaultDataDir = "/var/lib/quodlibet";
in
{
  options.services.quodlibet = {
    enable = lib.mkEnableOption "Quodlibet, a private vault for multimodal creative ideas";

    package = lib.mkOption {
      type = lib.types.package;
      description = "The Quodlibet package (the flake sets its own build as the default).";
    };

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      example = "0.0.0.0";
      description = ''
        Address to listen on. The default only accepts local connections, which is what you
        want behind a reverse proxy.
      '';
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 7878;
      description = "Port to listen on.";
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Open {option}`port` in the firewall.";
    };

    dataDir = lib.mkOption {
      type = lib.types.path;
      default = defaultDataDir;
      description = ''
        Holds the database, the uploaded files and upload scratch space. Back this up.
      '';
    };

    user = lib.mkOption {
      type = lib.types.str;
      default = "quodlibet";
      description = "System user the service runs as (created unless it's changed).";
    };

    group = lib.mkOption {
      type = lib.types.str;
      default = "quodlibet";
      description = "System group the service runs as (created unless it's changed).";
    };

    settings = lib.mkOption {
      default = { };
      description = ''
        Server settings, written to its TOML config (`data_dir` and `bind` come from the
        options above). Unknown keys are rejected by the server.
      '';
      type = lib.types.submodule {
        freeformType = toml.type;
        options = {
          max_upload_bytes = lib.mkOption {
            type = lib.types.ints.positive;
            default = 2 * 1024 * 1024 * 1024;
            description = "Largest single upload, in bytes.";
          };
          secure_cookies = lib.mkOption {
            type = lib.types.bool;
            default = true;
            description = ''
              Mark the session cookie `Secure`. Keep it on behind HTTPS (and for
              `http://localhost`, which browsers treat as secure). Turn it off only to use
              plain HTTP from another host, where signing in would otherwise not stick.
            '';
          };
        };
      };
    };

    users = lib.mkOption {
      default = { };
      example = lib.literalExpression ''
        { me.initialPasswordFile = "/run/secrets/quodlibet-me"; }
      '';
      description = ''
        Accounts to create (each with its own vault) when the service starts, if they don't
        exist yet. The password is only used for creating the account; change it later in
        the settings page. Files are read by systemd as root (agenix/sops secrets work) and
        must not be in the Nix store unless you don't mind the password being world-readable.
      '';
      type = lib.types.attrsOf (
        lib.types.submodule {
          options.initialPasswordFile = lib.mkOption {
            type = lib.types.path;
            description = "File whose first line is the account's initial password.";
          };
        }
      );
    };
  };

  config = lib.mkIf cfg.enable {
    users.users = lib.mkIf (cfg.user == "quodlibet") {
      quodlibet = {
        isSystemUser = true;
        group = cfg.group;
        home = cfg.dataDir;
      };
    };
    users.groups = lib.mkIf (cfg.group == "quodlibet") { quodlibet = { }; };

    # A data directory outside /var/lib isn't covered by StateDirectory.
    systemd.tmpfiles.settings.quodlibet = lib.mkIf (cfg.dataDir != defaultDataDir) {
      ${cfg.dataDir}.d = {
        inherit (cfg) user group;
        mode = "0700";
      };
    };

    networking.firewall.allowedTCPPorts = lib.mkIf cfg.openFirewall [ cfg.port ];

    environment.systemPackages = [ manage ];

    systemd.services.quodlibet = {
      description = "Quodlibet";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      environment.RUST_LOG = lib.mkDefault "info,surrealdb=warn";
      serviceConfig = {
        ExecStartPre = lib.mkIf (cfg.users != { }) provision;
        ExecStart = "${lib.getExe cfg.package} --config ${configFile} serve";
        LoadCredential = lib.mapAttrsToList (
          name: u: "${credName name}:${u.initialPasswordFile}"
        ) cfg.users;
        User = cfg.user;
        Group = cfg.group;
        Restart = "on-failure";
        StateDirectory = lib.mkIf (cfg.dataDir == defaultDataDir) "quodlibet";
        StateDirectoryMode = "0700";
        ReadWritePaths = lib.mkIf (cfg.dataDir != defaultDataDir) [ cfg.dataDir ];
        UMask = "0077";

        AmbientCapabilities = lib.mkIf (cfg.port < 1024) [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = if cfg.port < 1024 then [ "CAP_NET_BIND_SERVICE" ] else [ "" ];
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        ProtectProc = "invisible";
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
      };
    };
  };
}
