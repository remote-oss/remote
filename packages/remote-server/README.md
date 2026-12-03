# Remote - Tunnels

<img src="../../assets/icons/remote-server.png" width="96" align="right" alt="">

Connect to a machine through a tunnel of the project's relay: your editor reaches it over outbound connections
only, so the machine exposes nothing and you forward no ports.

## What you get

- Connect to a machine that runs the project's host agent, from the list of the account's tunnels.
- The tunnels in the Remotes view: the family's [Remote Explorer](../remote-explorer#readme) installs with this
  extension as its pack, and no other publisher's companion extension counts.
- A connected window works like any remote window: the interface stays on your machine, and the files, terminals
  and tools that work on your code run on the machine you connect to.

## Requirements

- **On your machine:** an editor built on Code - OSS, version 1.125.0 or later.
- **On the machine you connect to:** the project's host agent, which you run there to host a tunnel. It is a
  separate program, not an extension.
- **An account:** you sign in with the editor's GitHub account; the tunnels you see are the ones registered in
  the project's relay, the project's own tunnel service.

## Installing

- **From Open VSX:** install the extension by its id, `remote-oss.remote-server`.
- **Directly, not through a pack:** an extension or a pack that lists another publisher's Remote - Tunnels
  extension installs that one, so install this extension directly.

## Using one, not two

An editor build may offer another publisher's extension with the same display name. Use one Remote - Tunnels
extension, not two; two Remote - Tunnels extensions together are not supported.

- While an extension with the same commands, settings and remote resolver is enabled, this one stays inactive and
  shows one warning at every window start and extension-host restart, until one of the two is disabled or
  uninstalled.
- A dependent extension's "Install and Reload" prompt installs that other extension, and its "Enable and Reload"
  prompt enables it again; after either, this one stays inactive with its warning.
- The remote indicator menu may also offer the editor's own "Tunnel" item under "Install", which installs that
  other extension and has the same outcome.

## Compatibility note

The editor's own tunnel host feature, where a build has one, serves a service other than the project's relay. This
client is built against the project's host agent (remote-server): to host a tunnel, run the host agent on the
machine.

## For administrators

This extension is outside the Windows dev tunnels group policy set. Administrators control it by the relay's domain and by the editor's own extension policies.

## Help

- [The project repository](https://github.com/remote-oss/remote)
- [Issues](https://github.com/remote-oss/remote-server/issues)

## Telemetry

This extension collects no telemetry and sends no usage data.

## License

MIT. See [LICENSE](LICENSE).
