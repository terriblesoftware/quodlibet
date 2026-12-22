# NixOS VM test for the module: `nix build .#checks.x86_64-linux.nixos` (or `just nixos-test`).
{ pkgs, module }:
pkgs.testers.runNixOSTest {
  name = "quodlibet";

  nodes.machine = {
    imports = [ module ];
    services.quodlibet = {
      enable = true;
      # A store path is fine for a test password; use a real secret in practice.
      users.alice.initialPasswordFile = pkgs.writeText "alice-password" "correct horse battery";
    };
  };

  testScript = ''
    import json

    def login(user, password):
        body = json.dumps({"username": user, "password": password})
        return machine.succeed(
            "curl -sf -c /tmp/jar -o /dev/null -w '%{http_code}' "
            "-H 'content-type: application/json' "
            f"-d '{body}' http://127.0.0.1:7878/api/v1/auth/login"
        )

    machine.wait_for_unit("quodlibet.service")
    machine.wait_for_open_port(7878)

    with subtest("serves the web UI and the API"):
        machine.succeed("curl -sf http://127.0.0.1:7878/ | grep -qi '<html'")
        machine.succeed("curl -sf http://127.0.0.1:7878/api/v1/health")

    with subtest("the declared user exists and can sign in"):
        assert login("alice", "correct horse battery") == "200"
        me = json.loads(machine.succeed("curl -sf -b /tmp/jar http://127.0.0.1:7878/api/v1/me"))
        assert me["user"]["username"] == "alice", me

    with subtest("provisioning is idempotent across restarts"):
        machine.systemctl("restart quodlibet.service")
        machine.wait_for_open_port(7878)
        assert login("alice", "correct horse battery") == "200"

    with subtest("quodlibet-manage explains that the server holds the database"):
        out = machine.fail("quodlibet-manage user add bob --password-stdin <<< 'another good password' 2>&1")
        assert "Stop it first" in out, out

    with subtest("quodlibet-manage works with the service stopped, as the service user"):
        machine.systemctl("stop quodlibet.service")
        machine.succeed("quodlibet-manage user add bob --password-stdin <<< 'another good password'")
        machine.succeed("quodlibet-manage gc")
        machine.succeed("test -z \"$(find /var/lib/quodlibet ! -user quodlibet)\"")
        machine.systemctl("start quodlibet.service")
        machine.wait_for_open_port(7878)
        assert login("bob", "another good password") == "200"

    with subtest("the data directory is private"):
        machine.succeed("test \"$(stat -c %a /var/lib/quodlibet)\" = 700")
  '';
}
