# Changelog

## Next release

- **On Windows, copying the stored configuration into the workspace and deleting the stored one opens the workspace copy.**
  It was written but not opened in a preview editor, as it is on Linux and macOS.
- **The container log opens in a terminal named "Dev Containers", not in the Output panel.** "show log" in a progress
  notification, "Show Log" in a dialog and "Dev Containers: Show Container Log" reveal it, and revealing it again
  focuses the same terminal. Each activation of the extension writes its log to its own `remoteContainers-<time>.log` in
  the window's log folder.
- **"Dev Containers Developer: Show All Logs..." and "Dev Containers: Show Previous Log" open the log files.** The first
  lists the files of every window and session of the profile, newest first, and opens the one you pick as a log; the
  second opens the newest file of an earlier activation, or says there is none. The files start each line with its
  time in UTC.
- **An attached container forwards the `forwardPorts` of its attach configuration file** (and of the image's label)
  when the window connects, as a dev container does. Windows attached to a Kubernetes pod or an Apple container
  forward nothing on their own.
- **In an attached container, saving the remote settings is no longer lost when the container's configuration file
  is open in an editor.** The settings (and the window's folder) are written into the open file and saved. If that
  editor has unsaved changes of your own, they are added there without saving, and the Dev Containers log says so.
- **Settings from `customizations.vscode.settings` now apply in the container.** A container created by an earlier
  version gets them on its next connect. They are written once for each container, so an edit applies at the next
  Rebuild Container, and a failed write now ends the connect with an error instead of passing silently.
- **X11 and Wayland forwarding.** On a Linux client whose editor has a display, a container opened from it gets an
  X11 socket in `/tmp/.X11-unix` and `DISPLAY` set for its sessions, and a Wayland socket of the host's is mounted into
  a container the connect creates, with `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` set to match. A configuration that sets
  its own `DISPLAY` is left alone. The new setting `dev.containers.mountWaylandSocket` (on by default) stops the Wayland
  mount in containers created after it is turned off.
- **Clone Repository in Container Volume connects when the repository's `devcontainer.json` sets
  `updateRemoteUserUID` to `true`.** A volume clone keeps its container user's ids as the image has them, whatever the
  property says, so the window no longer shows "An error occurred setting up the container."
- **Attaching to a running container shows "Configuring Dev Container (show log)" in the status bar while its
  `postAttachCommand` runs.** The command's output still goes only to the Dev Containers log: no terminal opens.
- **New developer command "Dev Containers Developer: Test Connection".** In a window connected to a dev container or an
  attached container it logs three timed round trips to the container and three to the host in the Dev Containers log.
  It shows nothing and changes nothing.
- **A clone's credential and host-key questions show again, and the installed CLI runs.** Their programs were left out of
  the package.
- **An attached container's `postAttachCommand` runs in the remote user's home when the attach file's
  `workspaceFolder` doesn't start with `/`.** The window already opened no folder for such a value; the command now runs
  too, instead of failing on the folder, and the Dev Containers log names the ignored value.
- **A window attached to a running container names the container in its title as soon as it connects.** It often
  showed `[vscode-remote]` instead, and kept it. The same goes for windows attached to a
  Kubernetes pod's container.
- **A Docker program that isn't there gets the dialog for where the window is.** In a local window on Windows, every
  command that checks Docker, both Clean Up commands included, shows "Dev Containers require Docker to run." with
  Install and Cancel. In a window on an SSH host it shows "Docker version 17.12.0 or later required on remote host."
  with OK alone, naming the program unless it is `docker`. On Linux and macOS a local window keeps its dialog.

### Known issues

- **In a Remote - WSL window without Docker, the dialog's Install opens Docker's install instructions;** in a Windows
  window it runs Install Docker in WSL, which for now checks what WSL has and says what stops it; the install itself comes
  later.

## 0.1.2

- **Security: the VS Code Server on the shared `vscode` volume comes only from a copy no other account can change.**
  The download is kept in a folder only root can write and checked against its hash before root installs it, so a
  process running as another user in the container can't replace it. Folders an earlier version set aside are
  cleaned up.
- **New setting `remote.serverDownloadRedirectHosts`:** list extra hosts that a VS Code Server download may be
  redirected to, in your user settings, instead of editing the editor's `product.json`.
- **Clone Repository in Container Volume... connects on Windows and macOS.** A repository cloned into a volume keeps
  its container user's ids unless its `devcontainer.json` sets `updateRemoteUserUID`. Changing them failed on Windows
  and macOS, so the window never connected.
- **On Windows, a configuration you add to a repository cloned into a volume is written into the volume,** not to your
  Windows disk.
- **Attach to Running Kubernetes Container... connects to clusters whose nodes run containerd.**
- **A failed Reopen in Container no longer stops the container:** it keeps running while the error dialog shows, and
  stops only when the window ends, as a working window's would.
- **A paused container stays paused:** closing or reloading a window never stops, and so never unpauses, a container
  that was paused. With Compose, a paused service is left paused while the window's other services stop.
- **No stray `.postStartCommandMarker`** appears in `~/.devcontainer/` when `devcontainer.json` sets neither
  `postStartCommand` nor `postAttachCommand`.

### Known limits

- **Help buttons ask before opening a website.** Install, License and Documentation open Docker's own pages, and the
  editor asks before it opens a site it doesn't trust yet. Choose Open, or add the site with Configure Trusted Domains.

## 0.1.1

- **Closing a window no longer stops a container that another window still uses.** When a window closed, Dev Containers
  compared the running containers by their short ids against the full ids the other windows had reported, so a
  container in use could look unused and be stopped. It now reads the full ids.
- **Built-in extensions could be unreadable in a dev container whose user isn't root.** Files the VS Code Server's
  archive marks readable only by their owner were installed readable by root alone, while the server runs as the
  container's user. The installed server is now readable by every user, and one an earlier version installed is
  fixed on the next connect; built-in extensions it couldn't read load once that container's VS Code Server restarts,
  for example after the container restarts.

## 0.1.0

### What's in this release

Develop inside a container that carries its own toolchain, so each project brings its environment with it.

Dev Containers opens a folder inside a container built from the folder's `devcontainer.json`. The editor's interface
stays on your machine; the files, terminals and extensions that need to run next to the code run in the container.

- **Reopen a folder in a container.** Open a folder that has a `.devcontainer/devcontainer.json` and run
  **Dev Containers: Reopen in Container**. The window reloads inside the container the file describes.
- **Clone a repository into a container volume** with **Dev Containers: Clone Repository in Container Volume...**, so
  that its files never touch your machine's disk.
- **Attach to a running container.** **Dev Containers: Attach to Running Container...** opens a window inside a
  container that is already running, whatever started it.
- **Find out what went wrong.** When a container cannot be set up, a dialog says why and offers to retry or to edit
  the `devcontainer.json` locally, and **Dev Containers: Show Container Log** has the whole story.

### Known limits

- The version lookups for Features in `devcontainer.json` run only in a trusted workspace. In Restricted Mode you see no
  version CodeLenses; hovers, completions and the deprecated-namespace warning still work.
- Before you trust the folder, Open Folder in Container... and Open Workspace in Container... show host requirements
  from the configuration file and from the folder's existing container, but not one that only the image's label records.
- "Set Label and Update devcontainer.json" won't save a configuration file that is a link to a file outside the
  workspace, or that isn't a valid JSON object.
- If you switch `remoteUser` to another account and reload, the window connects as that account, but files it creates
  in a bind mount keep the ids synchronized for the earlier account. Rebuild the container to synchronize them again.
- A port the configuration publishes with `appPort` shows no running process in the Ports view.
- The container's `devcontainer.metadata` label doesn't record the resolved remote user.
- "Attach to Running Kubernetes Container..." stops waiting for the pod list after 180 seconds. You can cancel it
  sooner with Escape.
- The container log opens in the Output panel.
- The interface is in English in every display language.

### Good to know

- The offer to reopen a folder in a container appears as soon as you open the folder, without waiting for Docker.
- Reopen in Container checks Docker and reads the configuration before the window reloads. If that takes a moment, a
  notification shows meanwhile, and you can cancel it.
- If you attach to a container that you didn't pick with Attach to Running Container... or in the Remote Explorer, you
  see the attach warning again.
- Open in Container in New Window, on a folder you haven't trusted, asks for trust in the new window, and the container
  starts only once you trust it.
- A dev container whose setup failed is stopped about ten seconds after the failure dialog, unless its `shutdownAction`
  is `none`. Retry starts it again.
- A Recent entry whose folder was deleted shows the setup failure dialog, and the log names the missing folder.
- A Feature that you list in `features` and in `dev.containers.defaultFeatures`, with ids that differ only in letter
  case, is installed once, with the options from `features`.
- When you copy a configuration from the user data folder into the workspace, the copy is made before you're asked
  whether to delete the original, so Keep leaves both.
- In a saved workspace whose first folder isn't on your disk, the configuration commands name that folder as the
  problem.
- A failed server download, or a window closed during the install, leaves nothing half-done behind.
- "Open Setting" in the dialog about the server's download source opens your user settings file at the setting.
- In the container, the server keeps its connection token and log next to its `bin/` folder, as `.<commit>.token` and
  `.<commit>.log`. Only its owner can read the token file.
- On the shared `vscode` volume, only root can change the server's folders, and a server runs only from an install that
  root made and sealed. Anything else found there is moved aside and installed again. A container that can't run
  commands as root installs the server in your own folder instead.
- An extension package from the shared volume's cache is installed only after its copy matches the checksum the gallery
  publishes. Otherwise the extension is installed from the gallery.

### Known issues

- **Closing a window can stop a container another window still uses**, for example a Compose service that another
  window uses, or the dev container an attach window is connected to. The other window disconnects; the container's
  files are kept. Fixed in 0.1.1.
- **Built-in extensions can be unreadable in a dev container whose user isn't root**, where the VS Code Server's
  archive marks some of their files readable only by their owner. Fixed in 0.1.1.
- **Clone Repository in Container Volume... doesn't connect on Windows or macOS.** The clone runs, but the window never
  connects to the container. Linux works. Fixed in 0.1.2.
- **Attach to Running Kubernetes Container... doesn't connect to clusters whose nodes run containerd**, which is most
  current clusters. The window stops before the server is installed. Fixed in 0.1.2.
- **A failed Reopen in Container stops the container about 10 seconds later, and unpauses a paused one.** When the
  connection fails, for example because the server can't start, the container is stopped while the error is still
  shown. A container you had paused ends up running instead. Fixed in 0.1.2.
- **A `.postStartCommandMarker` file appears in `~/.devcontainer/`** even when `devcontainer.json` sets neither
  `postStartCommand` nor `postAttachCommand`. It has no other effect. Fixed in 0.1.2.
- **Help buttons ask before opening a website.** Install, License and Documentation open Docker's own pages. The editor
  asks whether to open a site it doesn't trust yet: choose Open, or add the site with Configure Trusted Domains.

### Not in this release

New Dev Container..., Open Container Configuration File, Try a Dev Container Sample..., Clone Repository in Named
Container Volume..., Clone GitHub Pull Request in Container Volume..., running the Docker commands through WSL
(`dev.containers.executeInWSL`), Wayland socket forwarding, Apple containers, and, in the Dev Containers view, Attach in
Current/New Window with the attached folders' history and Remove Recent Folder.
