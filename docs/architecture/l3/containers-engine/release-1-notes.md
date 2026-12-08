# Release 1 notes: the list the release notes are built from

Each entry is worded for users, then cites where it comes from. A deviation from the spec lives here and nowhere else:
the catalogue allows a reason only on `core` and `deferred` rows (dike on #931).

Ships as 0.1.0 (#3368). The user-facing text is `packages/remote-containers/CHANGELOG.md` (ruling-3366-release-notes):
each entry's headline, worded as a product fact under "Known limits", with no id, ruling or comparison. The mapping to
the rulings stays here.

## Deviations

- **"Open Setting" in the dialog that says the server has no download source opens your user settings file at the
  setting**, not the Settings editor. Nothing is written to the file.
  - F-3902 AC-9, which the family shares, describes the Settings editor on the User tab. The Settings editor can't
    open in a window whose remote authority did not resolve (measured on VS Code 1.139.1 and VSCodium); the settings
    file opens there (athena on #737; spec question on remote-oss/remote-ssh#79). Rows: `ruling-ac9-json`.

- **A window that attaches to a container asks the attach warning again when the user never picked that container.**
  - F-0601 asks the warning once per profile. An `attached-container` authority can come from a link or an old recent
    entry, so the registration of the attached families connects only to a target the attach command or a row action
    recorded in the profile; any other target gets the warning whatever "Got It" said before. Confirming records it and
    connects, Cancel or Escape connects nothing, and the window stays trusted (F-0106 BR-13). Athena on #2186
    (`ruling-2186-attach-gate`), card containers-163.

- **A Feature named in `features` and again in `dev.containers.defaultFeatures`, differing only in letter case, is installed once, with the configuration's options.**
  - F-0414 AC-28 and BR-14 have `features` win on the same id; the dev container CLI merges the two lists by their ids'
    text, so it would install both and let the defaults' options apply last. The extension leaves out of
    `--additional-features` every default whose id equals a key of `features` ignoring case (athena on #1204;
    remote-oss/remote-containers#59, card containers-93). Rows: `ruling-case-merge`.

- **The pod listing of "Attach to Running Kubernetes Container" ends after 180 seconds with the listing's error.**
  - F-0604 7.E6 has the listing wait exactly as long as `kubectl` does (about 160 s against a black hole, and for ever
    with a broken kubeconfig). Ours shows the "Select pod" picker busy at once, lets Escape cancel it, and ends the
    wait at 180 s with the dialog "Error while attaching to Kubernetes container." (athena on #2110; ruling
    `ruling-2110-kubectl-bound`, card containers-190). A `kubectl` that answers in time is never cut.

- **The notification that offers to reopen a folder in a container appears at once and does not wait for Docker.**
  - F-0101 AC-20 has the offer wait for the Docker CLI's answer (observed after 12.3 to 12.6 s with a CLI that waits
    12 s), while commands from the palette work meanwhile. Ours decides from the folder's files alone, so the offer shows
    within a second whatever `dev.containers.dockerPath` names, a slow CLI, a missing path or a daemon that is not
    there, and shows no Docker error at startup (athena on #1808). Rows: `ruling-1808-no-docker-wait-part`.

- **Reopen in Container checks Docker and reads the configuration before the window reloads.** When that takes longer
  than half a second, a "Reading Dev Container Configuration" notification shows meanwhile, with Cancel.
  - F-0401 5.0 step 2 has the reload "within about 1 s"; the dev container CLI's read of the configuration can't
    promise that (ruling (c) on #929, card containers-24). The notification is F-0408's S283, with its Cancel (athena on
    2026-11-01, card containers-114).

- **Switching the dev container's `remoteUser` to another account and reloading the window connects** as that
  account, in the same container, with no rebuild. Files the new account creates in a bind mount keep its own
  user and group ids, because the ids were synchronized for the previous account. Rebuild the container to
  synchronize them again.
  - F-0416 7.E4 and AC-35 describe a failed connect instead (ruling 16 on #737; spec question on
    remote-oss/remote-containers#63).

- **A port the configuration publishes with `appPort` shows no running process, and the status item lists the published
  ports in the order of `appPort`.** The row's Running Process stays empty and its icon is the one without a process,
  even while something listens on the port. The status item reads `Forwarded Ports: <first>, <second>`, in the order
  the configuration lists them.
  - F-1101 AC-40 describes the process, the icon with a process and the ports in the order `<container port>, <number>`.
    Core 1.139.1 takes a static row's process only when the authority resolves, and later processes update only the
    forwarded rows; the order is the one our resolver gives (athena on #1334; spec question on
    remote-oss/remote-containers#42). Rows: `ruling-1334`.

- **Fixed after 0.1.0 (#3779, #3817): a dev container whose setup failed is stopped about ten seconds after the failure dialog**, unless its
  `shutdownAction` is `none`; it is not left running. The dialog stays, and Retry or a reload starts the container
  again.
  - F-0415 AC-18b has the container keep running after the failure; F-0417 BR-5 stops a container whose window's
    connection ended, and a failed connect ends it (athena's ruling on #1331; spec question on
    remote-oss/remote-containers#32). Rows in 0.1.0: `ruling-1331`; since #3817, `c44-failure-stops` proves the container stays running until the window ends.

- **Picking a Recent entry of a dev container whose folder was deleted shows the setup failure, not "The 'docker'
  command was not found."** The window shows the remembered title and "Opening Remote...", then "An error occurred
  setting up the container." with Edit devcontainer.json Locally, More Actions... and Retry (the primary button).
  Retry and Reload Window show the dialog again; nothing is connected or created, and the log names the missing folder.
  - F-0502 AC-23 has the dialog say Docker was not found although Docker works; BR-20 itself calls that a side effect of
    the reference not checking the host folder. Ours checks the folder first and names the cause in the log (athena
    on #1053; spec question on remote-oss/remote-containers#57). Rows: `ruling-1053-folder`.

- **Open in Container in New Window on the row of a folder the profile does not trust shows core's trust question in the
  new window while that window is already on the container's authority**, not on the local folder. Trusting connects
  the window to the same container, which stays stopped until then; declining shows the notice that the folder is not
  trusted and leaves the window on the local folder, the container still stopped.
  - F-0902 AC-49 has the new window open on the local folder when the question shows. The extension asks it inside the
    new window's resolve, after the window has switched (athena on #1464, ruling-1464; spec question on
    remote-oss/remote-containers#80).

- **A download that fails leaves no partial archive, and a window closed during the install leaves no half-installed
  directory.** The download folder and the `vscode` volume are as they were before the attempt.
  - F-0503 AC-21 and AC-23 describe a `vscode-server-{platform}.tar.gz_{epoch-ms}` file per failed attempt and a
    `{commit}_{epoch-ms}` directory on the volume, both left behind (athena on #1591: `ruling-1591-no-partials`; spec
    question on remote-oss/remote-containers#34). Rows: `ruling-1591-no-partials` (AC-21), `ruling-1591-no-leftovers`
    (AC-23).

- **"Learn More" in the dialog that says the container doesn't meet the server's requirements opens our own
  requirements page, and "Open Documentation" opens our own documentation page.**
  - F-0503 AC-48 has "Learn More" open the reference's old-Linux FAQ and "Open Documentation" its resolve-failed page,
    both `aka.ms` addresses; the pick and the disconnected status it leaves are the ones the row proves. F-0503 AC-15
    has the same "Learn More" open that FAQ, and its row proves the same pick and status. Ours opens
    the requirements section of our README and our documentation instead (athena on #892, rulings 2 and 3; R-31, ADR-0008).
    Rows: `c163-requirements-learn-more` (AC-48), `s15-learn` (AC-15).

- **Add Files..., Add Dev Container Configuration Files... and Open Container Configuration File name a virtual
  folder in a saved workspace as the problem.** In a saved workspace whose first folder is not on the local file
  system, the reference reads the workspace file through that folder and reports "Problems loading workspace file";
  we report the folder, as Reopen in Container already does. The buttons and what they do are the same.
  - Rows: `ruling-1971-workspace-check`.
  - F-0807 AC-62 and F-0404 7.E10 describe the reference's text; ruled on remote-oss/remote#1971 (spec question on
    remote-oss/remote-containers#132).

- **Open Folder in Container... and Open Workspace in Container... don't show a host-requirements dialog for a
  requirement that only the image's own label records.** Requirements written in the configuration file, or recorded
  on the folder's existing container, still show before trust, as the reference does.
  - F-0206 BR-17 has the whole check run before the target's trust dialog for these two commands. Reading the image's
    label means asking the registries that the untrusted configuration names, and fetching its Features, before the
    user has trusted it, and these two commands ask for trust only in the window they open (F-0106), so no point
    before the reload is both safe and in time (athena on #2146 and #2152; ruling `ruling-2146-trust-first`; spec
    question on remote-oss/remote-containers#133).

- **The version lookups for Features in `devcontainer.json` run only in a trusted workspace.** In Restricted Mode the
  file shows no version CodeLenses; the Feature hover, the completions and the deprecated-namespace warning still work.
  - F-0810 PRE-2 has the lookup run whatever the trust state. A lookup asks the registries the file names, with the
    user's stored credentials for them, so an untrusted file could make the editor contact hosts of its choosing
    (athena on #2148; ruling `ruling-2148-lookup-trust`; spec question on remote-oss/remote-containers#133).

- **"Set Label and Update devcontainer.json" refuses a configuration file that is a link to a file outside the
  workspace, or that isn't a valid JSON object, when it would save it.** It shows an error naming the file, and
  changes nothing.
  - F-1103 saves the file it labels with no review step, so a repository could make it rewrite a file outside the
    workspace through a link. The reference writes through the link (athena on #2148, after dike's review; ruling
    `ruling-2148-write-guard`).

- **A container's `devcontainer.metadata` label records the configuration as the Dev Containers CLI writes it; the
  resolved remote user isn't added to it.**
  - F-0409 AC-4 has the label's JSON array end with the resolved `remoteUser`. Ours is the pinned CLI's, so a reader of
    the label doesn't find that entry (athena on #737, 2026-10-19, "acceptable, no pre-pass"; athena on #1609).
    Rows: `ruling-13`.

- **The "Configuring..." terminal is listed by "Terminal: Switch Active Terminal".** F-0415 AC-35 says it is not. The
  stable extension API has no option that keeps a terminal the user can see out of that picker: `isTransient`,
  `hideFromUser` followed by `show`, and the editor and panel locations were each measured on the pinned VSCodium, and
  core lists every terminal it shows. Every other clause of AC-35 holds (athena on #941 and #3614; Editor limitation
  #3618).

- **When you copy a configuration from the user data folder into the workspace, the copy is made before the question
  "Delete the configuration from the user data folder?", so it stays when you choose Keep.** If the workspace already
  has a configuration, the Overwrite, Cancel or Skip question comes first, with Skip as the primary button.
  - F-0801 AC-8 has the copy made only when the user chooses Delete. Ours follows F-0302's order, which owns the copy
    and delete surface (daedalus on #1204, 2026-10-20; athena on #1609). Rows: `ruling-d100-copy`.

- **In a container, the server's connection token and log are kept next to its `bin/` folder, as `.<commit>.token` and
  `.<commit>.log`.**
  - F-0503 AC-9 and AC-43 name `data/Machine/.connection-token-{commit}` and `data/logs/…/remoteagent.log`; a script
    that reads those paths doesn't find ours. The token file is readable by its owner only, and every connection line of
    the log comes from 127.0.0.1 (daedalus on #1372, 2026-10-31; athena on #1609). Rows: `ruling-server-layout`.

- **The operating system's own folder chooser on Windows and macOS is proved by the Linux row, through core, and no row drives it there.**
  - With the editor's own folder dialog off, Open Folder in Container... asks core for the folder, and core opens the
    operating system's chooser. The row that answers that chooser (F-0106 AC-50, `c123-native-dialog`) types into it
    with `xdotool` on an X11 display, which only the Linux launches have, so the Windows and macOS runs skip it. What
    the row proves is our code's part, which is the same on every system: the window switches and shows Opening
    Remote... before core asks, and the product acts on the answer. The chooser itself is core's and the operating
    system's. `reading-2831-native-dialog-linux` (athena on #2831), card #2831.

- **The shared `vscode` volume's server folders are closed to every user but root, and a server never runs from a
  folder that isn't root's sealed install.** Every commit folder is checked before a server runs from it. One that
  isn't a complete install of root's, closed to writes by any other user, is moved aside and installed again. A
  container that runs nothing as root installs the server in the user's own folder.
  - F-0419 AC-37 has the server folders 0777 and BR-16 uses existing content as it is. On a volume that every container
    of the daemon mounts, either lets one container's user plant the server another container runs. The volume root and
    the server folders are root 0755, root installs each commit folder sealed, and a volume 0.1.0 laid out is repaired
    on its first connect (athena on #3604, `ruling-3604-server-tree`). Rows: `v1`, `v2`, `v3`, `v4`, `s25`, and the root
    step's unit rows.

- **A cached extension package from the shared volume is checked before it is installed, and the container keeps its
  own copy of it.**
  - F-0419 AC-37 has the shared extensions cache 0777 and AC-5 has the container's entry link to the shared package. The
    cache is 1777, and a shared package is copied into the container's own cache, its copy checked against the SHA-256
    the gallery publishes for that version, and installed only when it matches; otherwise the extension comes from the
    gallery (athena on #3604, `ruling-3604-extension-cache`). Rows: `c105-shared`, `c105-planted`, `glibc-then-alpine`,
    and the cache's unit rows.

- **A value in a container's own settings (the Remote tab) can only narrow what sends your Git configuration and
  credentials into that container, and never widen it.** This holds for `dev.containers.copyGitConfig` and
  `dev.containers.gitCredentialHelperConfigLocation`: `false` in either place stops the copy. The location is the
  narrower of your value and the container's, ordered `none`, `system`, `global` (`global` writes the helper to the
  system file and to your own `~/.gitconfig`, `system` only to the system file): the container's value can move it
  toward `none`, and a `global` there never widens your `system`.
  - F-1001 and F-1002 BR-6 have the container's value win over the user's in both directions. A container can write its
    own settings file, so a value there that widens what the host sends into it would let the container take host
    data (dike on #2044, athena on #4192; `ruling-2044-machine-narrows`, card containers-181). Rows:
    `ruling-2044-machine-narrows`.

## Interim behaviour

- **"show log" in the progress notification, and the log commands, open the Dev Containers log in the Output panel.**
  They do not open a terminal named "Dev Containers". The log terminal (F-0104) comes in a later release.
  - F-0408 AC-17 and F-0301 AC-53 describe the terminal and stay deferred (athena on #737, ruling 5 as amended).

## How 0.1.0 was tested

Kept here, in the repository, and not in the packaged CHANGELOG, whose text is the registry's Changelog tab (#3833).

- 0.1.0 was built from `bcfa0916` and published before its Windows and macOS test runs were green (#3368).
- **Linux:** the full acceptance suite passed.
- **Windows and macOS:** both ran with known failures, most of them in the test harness rather than the extension.
  The ones still being read could hide product issues (#3368).
- **The conformance comparison** against the reference recordings (#3696, #3697) had no result yet at 0.1.0.
- **Not covered by the hosted runners:**
  - Docker Desktop: the Windows and macOS runners have none, so macOS was tested on colima (#3720, #3588).
  - podman off Linux (#3560).
  - Apple's container tool (#3589).
  - The native folder choosers (#3482).
- **Editor limitations:** #3618, #3547, #3703.
- 0.1.1 (`release/remote-containers-0.1.1`, #3833) changes only the shutdown helper's two container listings (`--no-trunc`) and the CHANGELOG.
