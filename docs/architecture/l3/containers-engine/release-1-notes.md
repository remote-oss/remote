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
    there, and shows no Docker error at startup (athena on #1808). Rows: `ruling-1808-no-docker-wait`.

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

- **A dev container whose setup failed is stopped about ten seconds after the failure dialog**, unless its
  `shutdownAction` is `none`; it is not left running. The dialog stays, and Retry or a reload starts the container
  again.
  - F-0415 AC-18b has the container keep running after the failure; F-0417 BR-5 stops a container whose window's
    connection ended, and a failed connect ends it (athena's ruling on #1331; spec question on
    remote-oss/remote-containers#32). Rows: `ruling-1331`.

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

## Interim behaviour

- **"show log" in the progress notification, and the log commands, open the Dev Containers log in the Output panel.**
  They do not open a terminal named "Dev Containers". The log terminal (F-0104) comes in a later release.
  - F-0408 AC-17 and F-0301 AC-53 describe the terminal and stay deferred (athena on #737, ruling 5 as amended).

## Known gaps and limits in 0.1.0

The user's decision of 2026-12-02 ships 0.1.0 without the every-platform-green bar (athena's cut on #3368, decisions
96bfa26). The changelog's "Known limits" and "Not in this release" are built from this list.

- **Security, accepted by the user for 0.1.0 ("Accept the risk", relayed by hermes, 2026-12-02):** the shared
  `vscode` volume's server folders can be changed from any container on the engine: `<commit>/` is owned by the
  installing container's remote user, not root (F-0419 AC-37's owner clause), and its parents are root 0777 without the
  sticky bit (volume-folders.ts), so any container user can rename an installed commit folder aside or pre-create a
  future one, and nothing checks an existing folder's owner before the server runs from it (proteus on #3681). #3604 (its design approved,
  decisions a7c0add) leads v0.1.1. The changelog's Security note gives users the workaround: a separate engine for
  untrusted repositories, and `docker volume rm vscode` after one was used.
- **Editor limitations:** #3618 (the lifecycle terminal is listed by Switch Active Terminal, F-0415 AC-35) and #3547
  (devcontainer.json's schemas are downloaded from GitHub, F-0502 AC-10).
- **Product gaps, fixed in 0.1.1:** the reopen offer in ssh-remote, wsl and tunnel windows (F-0402 AC-16, remote#3015);
  the Features' second line in Select Features and Configure Container Features (F-0804 AC-30, F-0807 AC-10 and AC-12,
  #3577); Inspect on a volume row (F-0902 AC-40); the attach pick's Learn More (F-0503 AC-47); the mirrored
  configuration's `~/` path (F-0807 AC-68, #3590); on Windows, a rebuild's build left running after Close Remote
  Connection (#3504, the bar's W9); the Recovery Container's window marks and S372 notice (F-0410 AC-16's title, indicator and S372 clauses, AC-17; the container itself is built and asserted by AC-14, AC-16a to AC-16c, #3609).
- **Not in 0.1.0** (families no release has taken yet; v0.2.0): running the CLI through WSL (F-0207, #2156 part B;
  its three settings, executeInWSL, executeInWSLDistro and forwardWSLServices, aren't contributed: M1, #3680), Git configuration copy and credential, agent and CLI forwarding (F-1001 to F-1006),
   the `devcontainer` CLI installer (F-1201), New Dev Container (F-0806),
  Open Container Configuration File (F-0812) and Try a Sample (F-0808).
- **Windows and macOS:** the bar's red classes are on #3368 (proteus, W1 to W13 and the macOS classes). Every class but
  W9 is the harness's, or still being read (W10, W11, W13).
