# Changelog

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

### Security note

Dev Containers keeps the VS Code server in a Docker volume named `vscode`, which every dev container on the same Docker
engine shares. In 0.1.0 the server's files belong to the container's user, not to root, so a dev container whose user
has the same user id (often 1000) can change the server that your other dev containers then run. A repository you don't
trust could use that to run code in your other dev containers. Version 0.1.1 makes the server's files root's, as they
should be. Until then:

- Open repositories you don't trust in dev containers on a Docker engine you don't use for the ones you do, for example
  a separate Docker context or machine.
- If you have already used a repository you don't trust, stop all dev containers and remove the volume with
  `docker volume rm vscode`. The next connection installs the server again from scratch.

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
- The "Configuring..." terminal that runs your lifecycle commands is listed by **Terminal: Switch Active Terminal**. The
  editor gives extensions no way to keep a terminal you can see out of that list.
- The warnings in `devcontainer.json` come from schemas the editor downloads from GitHub. If GitHub limits the download,
  some warnings are missing until a later download succeeds.
- The offer to reopen a folder in a container doesn't appear yet in an SSH, WSL or tunnel window.
- In **Add Dev Container Configuration Files...** and **Configure Container Features...**, Features show no description
  line, and typing filters them by name only.
- **Inspect** on a volume in the Remote Explorer does nothing.
- When an attached container doesn't meet the server's requirements, **More Actions...** also offers Learn More.
- The configuration picker shows a configuration kept in your user data folder with a `~/` path, not the full path.
- When a container cloned into a volume fails, **Edit devcontainer.json in Recovery Container** connects a recovery
  container, but its window isn't marked "[Recovery Container]" in the title or the remote indicator, and the
  notification offering to reopen in the container doesn't appear there.
- On Windows, if you choose **Close Remote Connection** while a container is being rebuilt, the build can go on running
  in the background.
- Our tests pass in full on Linux. On Windows and macOS, part of the suite doesn't run cleanly yet, mostly because of
  how the tests themselves are set up on those systems. The product issues found there so far are listed above, and a
  few failures are still being looked into.

### Not in this release

- **Running Dev Containers' commands through WSL.** On Windows, Dev Containers runs its commands on Windows itself, so
  the `dev.containers.executeInWSL`, `dev.containers.executeInWSLDistro` and `dev.containers.forwardWSLServices` settings
  aren't offered yet.
- **Your Git configuration and credentials in the container.** Dev Containers doesn't yet copy your `.gitconfig`,
  forward Git credentials, SSH or GPG agents, Docker credentials, or your GitHub CLI sign-in into the container.
- **Installing the `devcontainer` command-line tool.**
- **New Dev Container..., Open Container Configuration File and Try a Dev Container Sample.** Where a welcome view
  suggests trying a sample, it names it in plain words, with no link.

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
