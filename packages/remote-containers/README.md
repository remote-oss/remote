# Dev Containers

<img src="../../assets/icons/remote-containers.png" width="96" align="right" alt="">

Develop inside a container that carries its own toolchain, so each project brings its environment with it.

Dev Containers opens a folder inside a container built from the folder's `devcontainer.json`. The editor's interface
stays on your machine; the files, terminals and extensions that need to run next to the code run in the container.

This extension is under development; its features arrive in coming releases.

## What you can do

- **Reopen a folder in a container.** Open a folder that has a `.devcontainer/devcontainer.json` and run
  **Dev Containers: Reopen in Container**. The window reloads inside the container the file describes.
- **Clone a repository into a container volume** with **Dev Containers: Clone Repository in Container Volume...**, so
  that its files never touch your machine's disk.
- **Attach to a running container.** **Dev Containers: Attach to Running Container...** opens a window inside a
  container that is already running, whatever started it.
- **Find out what went wrong.** When a container cannot be set up, a dialog says why and offers to retry or to edit
  the `devcontainer.json` locally, and **Dev Containers: Show Container Log** has the whole story.

## Get started

1. Make sure Docker is installed and that the `docker` command works for your user.
2. Install the extension, and add its id, `remote-oss.remote-containers`, to `enable-proposed-api` in the editor's
   `argv.json`.
3. Open a folder that has a `devcontainer.json` and run **Dev Containers: Reopen in Container** from the Command Palette.

[The guide](../../docs/remote-containers/README.md) walks through each of these steps, with the editors it supports and
where to get the extension.

## Requirements

The server that powers a dev container window runs inside the container, so the container needs:

- a glibc image with glibc 2.28 or newer, with `libstdc++` and `ldconfig`, or an Alpine (musl) image, on a 64-bit
  Intel/AMD or 64-bit ARM machine;
- `sh` and `tar`. The editor downloads the server archive and copies it in, so the container needs neither `wget` nor
  `curl` for it.

The extension checks this every time a window connects. When the container does not meet the requirements, the dialog
shows the output of the check, and **Learn More** opens this section.

On your machine you need a supported editor and Docker;
[Before you start](../../docs/remote-containers/README.md#before-you-start) has the details.

## Mount performance and container volumes

A folder that a dev container mounts from the machine the editor runs on is read and written across two systems, and on
Windows and macOS hosts that bridge makes file access slower than inside the container. Keeping a repository in a Docker
volume avoids the bridge, because the files then live in the engine's own storage. When a Windows-side Docker command
runs the engine, the Details view marks each bind mount with an **I/O performance** row, and its information action opens
this section.

**Dev Containers: Clone Repository in Container Volume...** is the quick way to put a repository in a volume.

## Good to know

- Dev Containers collects no telemetry.
- If another Dev Containers extension is enabled, this one steps aside and tells you so, because both use the same
  commands, settings and remote connections. Disable one of the two and reload the window.
- A container runs the code it holds. Clone only repositories whose authors you trust, and attach only to containers
  whose image and contents you trust. The guide explains
  [what cloning runs](../../docs/remote-containers/README.md#only-clone-what-you-trust) and
  [what attaching runs](../../docs/remote-containers/README.md#attaching-to-a-running-container).

## Documentation

[The guide](../../docs/remote-containers/README.md) covers the first container, cloning into a volume, where the
editor's server comes from, attaching to a running container, and
[what to do when a container can't be set up](../../docs/remote-containers/README.md#when-the-dev-container-cant-be-set-up).

## License

MIT. See [LICENSE](LICENSE).

<details>
<summary>For maintainers</summary>

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the package manifest and activation: the guard against another enabled Dev Containers extension, the proposed-API setup, and the Dev Containers log; the connect to a dev container, with its progress, its label and its failure dialog with Retry, Edit Locally and More Actions...; the checks of the Docker command before a dev container opens and inside the resolve, with their dialogs |
| Components | `containers.package-shell` (`package.json`, `identifiers.json`, `src/activation.ts`, `src/extension.ts`); `containers.engine-host` (`src/engine/`: the Docker CLI behind a port, and its Node adapter); `containers.engine` (`src/engine/` and `src/surfaces/engine-dialogs.ts`: the pre-flight checks of the Docker CLI and their dialogs); `containers.exec` (`src/exec/`: the host channel and the dialer over `docker exec`, the relay script); `containers.cli-bridge` (`src/cli/`: the dev container CLI as a program, its arguments, its output, its override file and what it echoes of the user's secrets; `src/programs/cli-preload.ts`); `containers.reopen` (`src/authority/`: the payload of a dev-container authority; `src/open/`: the Reopen in Container command, its ports and its configuration lookup); `containers.connector` (`src/connect/` and `src/authority/`: the connector of the `dev-container` authority, its server steps, its relay on the host's loopback, its failures and the payload of the authority); `containers.recovery` (`src/surfaces/`: the failure dialog and its quick pick, the presenter that waits for the user, the texts they show, and their editor adapters; `src/open/pending-edit.ts` and `src/state/`: the configuration file that Edit Locally opens in the next window, which is a file of the extension's storage taken once, as the rebuild intent is, and the expiring map in `globalState` of the other records); `containers.shutdown-manager` (`src/shutdown/`, `src/programs/shutdown-helper.ts` and `src/programs/helper-launcher.ts`: the registry of the connections that windows tell the shutdown helper about, its ten-second check and its `docker stop`, the effective `shutdownAction`, the helper program and its launcher) |
| Allowed imports | `jsonc-parser`, `lib-authority`, `lib-forwarding`, `lib-helper`, `lib-host`, `lib-identifiers`, `lib-log`, `lib-product`, `lib-server`, `lib-standdown`; `vscode` and `node:` modules in `src/extension.ts` only; `node:` modules in `src/engine/node-engine-host.ts`, `src/exec/`, `src/cli/node-cli-host.ts`, `src/cli/node-cli-ports.ts`, `src/cli/override-files.ts`, `src/cli/cli-paths.ts`, `src/line-splitter.ts`, `src/open/config-candidates.ts`, `src/volumes/build-context.ts`, `src/volumes/bootstrap-files.ts` and `src/programs/` |
| Coverage exclusions | `src/extension.ts`: it loads the `vscode` module, which exists only in the extension host; `src/engine/node-engine-host.ts`: it spawns real processes, which the server acceptance rows cover; `src/programs/cli-preload.ts`: it runs as a preload in the CLI's own process, which the preload row covers; `src/programs/shutdown-helper.ts` and `src/programs/helper-launcher.ts`: each runs as a program of its own over real sockets and processes, and the launcher starts a detached one, which the acceptance run covers; `src/programs/askpass.ts`: it runs as the askpass program of git and ssh, one call of lib-helper's `runAskpassMain`, which lib-helper's askpass rows cover; `src/programs/cli-launcher.ts`: it runs as the `devcontainer` command of a user's shell, over the disk, real processes and the terminal, and the rows of `tests/acceptance/containers-cli/user-cli.test.ts` cover it, while every decision of it is in `src/cli-bin/` under unit rows |

</details>
