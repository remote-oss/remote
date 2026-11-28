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

### Known limits

- **The notification that offers to reopen a folder in a container appears at once.** It's decided from the folder's
  files alone, so it shows within a second whatever `dev.containers.dockerPath` names, and shows no Docker error at
  startup.
- **Reopen in Container checks Docker and reads the configuration before the window reloads.** When that takes longer
  than half a second, a "Reading Dev Container Configuration" notification shows meanwhile, with Cancel.
- **"Open Setting" in the dialog that says the server has no download source opens your user settings file at the
  setting.** Nothing is written to the file.
- **A window that attaches to a container you didn't pick with Attach to Running Container... or a row of the Remote
  Explorer asks the attach warning again**, whatever "Got It" said before. Confirming connects, Cancel or Escape
  connects nothing, and the window stays trusted.
- **Open in Container in New Window, on the row of a folder the profile doesn't trust, asks the trust question in the
  new window once that window is on the container's connection.** Trusting connects it to the container, which stays
  stopped until then. Declining shows the notice that the folder isn't trusted and leaves the window on the local folder,
  with the container still stopped.
- **Open Folder in Container... and Open Workspace in Container... show no host-requirements dialog for a requirement
  that only the image's own label records.** Requirements written in the configuration file, or recorded on the
  folder's existing container, still show before you trust the folder.
- **The version lookups for Features in `devcontainer.json` run only in a trusted workspace.** In Restricted Mode the
  file shows no version CodeLenses; the Feature hover, the completions and the deprecated-namespace warning still work.
- **"Set Label and Update devcontainer.json" refuses to save a configuration file that is a link to a file outside the
  workspace, or that isn't a valid JSON object.** It shows an error naming the file, and changes nothing.
- **A Feature named in `features` and again in `dev.containers.defaultFeatures`, with ids that differ only in letter
  case, is installed once**, with the options from `features`.
- **Switching the dev container's `remoteUser` to another account and reloading the window connects as that account,
  in the same container, with no rebuild.** Files the new account creates in a bind mount keep its own user and group
  ids, because the ids were synchronized for the previous account. Rebuild the container to synchronize them again.
- **A container's `devcontainer.metadata` label holds the configuration as the Dev Containers CLI writes it**, with no
  entry for the resolved remote user.
- **In a container, the server's connection token and log are kept next to its `bin/` folder**, as `.<commit>.token`
  and `.<commit>.log`. The token file is readable by its owner only.
- **A server download that fails leaves no partial archive, and a window closed during the install leaves no
  half-installed folder.** The download folder and the `vscode` volume are as they were before the attempt.
- **A dev container whose setup failed is stopped about ten seconds after the failure dialog**, unless its
  `shutdownAction` is `none`. The dialog stays, and Retry or a reload starts the container again.
- **Picking a Recent entry of a dev container whose folder was deleted shows "An error occurred setting up the
  container."**, with Edit devcontainer.json Locally, More Actions... and Retry, and the log names the missing folder.
  Retry and Reload Window show the dialog again; nothing is connected or created.
- **In a saved workspace whose first folder isn't on the local file system, Add Dev Container Configuration Files...,
  Add Files... and Open Container Configuration File name that folder as the problem.**
- **When you copy a configuration from the user data folder into the workspace, the copy is made before the question
  "Delete the configuration from the user data folder?"**, so it stays when you choose Keep. If the workspace already
  has a configuration, the Overwrite, Cancel or Skip question comes first, with Skip as the primary button.
- **A port the configuration publishes with `appPort` shows no running process.** Its row's Running Process stays empty
  and its icon is the one without a process, even while something listens on the port. The status item lists the
  published ports in the order of `appPort`.
- **The pod listing of "Attach to Running Kubernetes Container..." ends after 180 seconds** with the dialog "Error while
  attaching to Kubernetes container.". The "Select pod" picker shows busy at once, and Escape cancels it.
- **"show log" in the progress notification, and the log commands, open the Dev Containers log in the Output panel.**
