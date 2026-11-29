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
