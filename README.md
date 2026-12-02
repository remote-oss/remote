<p align="center">
  <img src="assets/hero.png" width="100%" alt="remote-oss: remote development for Code - OSS and the editors built on it">
</p>

# remote-oss

Open-source remote development for Code - OSS and the editors built on it, such as VSCodium.

Open a folder on another machine over SSH, or inside a container, and work on it as if it were on your own disk. The
editor's interface stays on your machine; the files, terminals, language servers and extensions that need to run next
to the code run where the code is.

> [!NOTE]
> remote-oss is in active development and has not reached 1.0. Remote - SSH and Dev Containers come first, with Remote
> Explorer and the SSH configuration editor alongside them. WSL and Remote - Tunnels are being built and are not part
> of the first release. Remote Repositories is planned.

## The extensions

Each extension has its own page with what it needs and how to start.

<table>
  <tr>
    <th width="68"></th>
    <th align="left">Extension</th>
    <th align="left">Status</th>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-ssh.png" width="44" alt=""></td>
    <td><a href="packages/remote-ssh#readme"><b>Remote - SSH</b></a><br>Work on any machine you can reach over SSH as if the code were on your own disk.</td>
    <td>First release</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-containers.png" width="44" alt=""></td>
    <td><a href="packages/remote-containers#readme"><b>Dev Containers</b></a><br>Develop inside a container that carries its own toolchain, so each project brings its environment with it.</td>
    <td>First release</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-explorer.png" width="44" alt=""></td>
    <td><a href="packages/remote-explorer#readme"><b>Remote Explorer</b></a><br>Every remote target in one view: SSH hosts and containers, one click away.</td>
    <td>First release</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-ssh-edit.png" width="44" alt=""></td>
    <td><a href="packages/remote-ssh-edit#readme"><b>Remote - SSH: Editing Configuration Files</b></a><br>Highlighting and completion for SSH config files, with every keyword documented as you type.</td>
    <td>First release</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-extensionpack.png" width="44" alt=""></td>
    <td><a href="packages/remote-extensionpack#readme"><b>Remote Development</b></a><br>The pack: one install that brings in Dev Containers and Remote - SSH together.</td>
    <td>First release</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-wsl.png" width="44" alt=""></td>
    <td><a href="packages/remote-wsl#readme"><b>WSL</b></a><br>Open your Linux projects in WSL and use Linux tools from a Windows editor, without leaving it.</td>
    <td>In development</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-server.png" width="44" alt=""></td>
    <td><a href="packages/remote-server#readme"><b>Remote - Tunnels</b></a><br>Reach your machines from anywhere through a secure tunnel, with nothing to expose and no ports to forward.</td>
    <td>In development</td>
  </tr>
  <tr>
    <td width="68" align="center"><img src="assets/icons/remote-repositories.png" width="44" alt=""></td>
    <td><b>Remote Repositories</b><br>Open a remote repository and work on it without cloning it to your disk.</td>
    <td>Planned</td>
  </tr>
</table>

## Why remote-oss

- **Open source, all of it.** Every extension is here in this repository, under the MIT licence.
- **No telemetry.** None of the extensions collects or sends any.
- **Made for Code - OSS editors.** The extensions know where to find the matching server for VSCodium and VSCodium
  Insiders, and for any other editor you can name the source with one setting.
- **Your tools, unchanged.** Remote - SSH drives the OpenSSH client you already have and reads your `~/.ssh/config`: if
  a host works in your terminal, it works here. Dev Containers builds from the `devcontainer.json` in your project, with
  the Docker you already run.
- **Nothing to set up on the other side.** The extension installs what it needs on the host or in the container for
  you. An SSH host needs no editor, no software installed by hand and no administrator rights.
- **A good neighbour.** When another publisher's extension of the same name (Remote - SSH, Dev Containers or Remote
  Explorer) is enabled, ours steps aside and tells you so, rather than running twice.

## Get started

You need an editor built on Code - OSS, version 1.125.0 or later.

1. **Install an extension.** [Remote - SSH](packages/remote-ssh/README.md#installing) and
   [Dev Containers](docs/remote-containers/README.md#1-install-the-extension) each say where to get it.
2. **Let the editor enable its proposed APIs.** This is a short entry in the editor's `argv.json` that names each
   extension you use. Each extension's page shows it: [Remote - SSH](packages/remote-ssh/README.md#the-proposed-api),
   [Dev Containers](docs/remote-containers/README.md#2-let-the-editor-enable-the-proposed-apis) and
   [Remote Explorer](packages/remote-explorer/README.md#the-proposed-api).
3. **Connect.** Run **Remote-SSH: Connect to Host...** or **Dev Containers: Reopen in Container** from the Command
   Palette.

The step-by-step guides take you from the install to the first folder open:

- [Getting started with Remote - SSH](docs/remote-ssh/getting-started.md)
- [Getting started with Dev Containers](docs/remote-containers/README.md)

## Documentation

- **Remote - SSH:** [the guide](docs/remote-ssh/README.md), with its commands, settings and what to do when a
  connection fails; [SSH configuration files](docs/remote-ssh/ssh-config.md);
  [what a Linux host needs](docs/remote-ssh/linux-prerequisites.md);
  [hosts older than the server supports](docs/remote-ssh/old-linux-hosts.md).
- **Dev Containers:** [the guide](docs/remote-containers/README.md), from the first container to cloning a repository
  into a volume and attaching to a running container.

## Building from source

You need Node.js (the version in `.node-version`) and pnpm (the version in `package.json`).

```sh
pnpm install --frozen-lockfile
pnpm package
```

`pnpm package` builds every extension and writes its VSIX file to `dist/`. [DEVELOPMENT.md](DEVELOPMENT.md) describes
the checks and tests that CI runs, and how the repository is laid out.

| Path | What it holds |
|---|---|
| `packages/remote-*` | The extensions, one folder each. |
| `packages/lib-*` | The libraries the extensions share. |
| `packages/tunnel-*` | The services behind Remote - Tunnels. |
| `docs/` | The user guides, one folder for each extension. |
| `tests/` | The conformance and acceptance suites. |
| `tools/` | The build, packaging and checking tools. |

## License

MIT. See [LICENSE](LICENSE).
