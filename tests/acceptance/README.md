# Acceptance tests

The acceptance tests run in the editor under test, with the packaged extensions installed, against an SSH host in a
container. They prove the wiring and the host interaction; what the libraries decide on their own is unit-tested in
the packages.

```sh
pnpm test:acceptance    # on Linux without a display: xvfb-run --auto-servernum pnpm test:acceptance
```

The command packages the extensions, then `tools/acceptance.ts`:

1. builds the host image from `host/` (Alpine with OpenSSH's server, libstdc++, git and Node.js, key login only, the user `harness` with the
   POSIX `sh` login shell, TCP forwarding allowed);
2. makes an Ed25519 key pair for the run and starts the host with its public key on a free local port;
3. writes an `ssh_config` whose `Host harness` reaches the host with that key, its own known-hosts file and no agent (and whose `Host 127.0.0.1` block reaches it by the address as typed),
   sets it as `remote.SSH.configFile` in the editor's user settings, and waits until the host accepts SSH;
4. bundles `suite/*.test.ts` into `dist/` and starts `@vscode/test-cli` with `vscode-test.mjs`: VS Code 1.139.1, a
   fresh user-data and extensions folder, the packaged VSIX of each extension under test, and the proposed API
   enabled for them on the command line;
5. removes the container and the run's folder, whatever the outcome.

Prerequisites: Node.js and pnpm as for the repository, Docker (or Podman behind the `docker` command), the OpenSSH
client, and on Linux without a display, `xvfb`.

## Writing a test

A test file is `suite/<area>.test.ts` and uses Mocha's `describe` and `it`; a test is named after the criterion it
proves. `suite/harness.ts` gives:

- `overSsh(command)`: the output of a command run on the host through the harness's SSH configuration;
- `onHost(...command)`: the output of a command run in the host container directly (`docker exec`), to check what an
  extension did there.

The extension host sees these variables:

| Variable | Value |
|---|---|
| `REMOTE_OSS_ACCEPTANCE` | `1`. The one switch with which an extension installs its harness adapters: dialogs answered from a script and recorded, the log readable by the tests. A user's editor never sets it. A package reads it in exactly one place, the adapter selection at activation, and no shipped README or string mentions it. |
| `HARNESS_SSH_CONFIG` | The `ssh_config` with `Host harness`, also set as `remote.SSH.configFile` in the user settings. |
| `HARNESS_CONTAINER` | The host container's id. |
| `HARNESS_RUN_FOLDER` | The run's folder: keys, known hosts, user data, extensions. |
| `HARNESS_PATH_EXTRA` | The run's folder of stand-in programs (`<run>/path-extra`), first on every launch's PATH and empty until a row writes a program into it, as `scriptProgram` does. |
| `HARNESS_USER_DATA` | The launch's user-data folder, the one its editor starts on: `<run>/user-data-<label>` for a plain launch, `<run>/user-data` for the others. A test reads the editor's settings, state and logs there. |
| `HARNESS_EXTENSIONS_FOLDER` | A plain launch's extensions folder, the one its editor runs with: `<run>/extensions-<label>` when the launch has extensions of its own or starts VS Code, `<run>/extensions` otherwise. A test reads it by this name, never by the launch's label, so a launch run in parts finds its own. |
| `HARNESS_VSIX_FILES` | The VSIX files installed, separated by the platform's path delimiter. |
| `REMOTE_OSS_ACCEPTANCE_SCRIPT` | The JSON file `{"entries": [...]}` that remote-ssh's scripted adapters answer from, with `"defaults"` beside the entries on a Windows client. Each entry names a surface, a text the question must contain, and the answer; the adapters answer only the next entry in order, answer anything else from the script's default for its surface, recorded with `"default": true` and leaving the cursor where it was, dismiss it when there is none, and the licence modal can only be declined. The harness writes the defaults (`tools/script-file.ts`): on a Windows client the platform pick is answered `linux` (athena's ruling on #5197). An entry with an `after` is a held one: it answers only after the signal file of that name in `REMOTE_OSS_ACCEPTANCE_SIGNALS` exists. |
| `REMOTE_OSS_ACCEPTANCE_RECORD` | The file the adapters append one JSON line per question to: the surface, the question, the answer (a masked input's text is `<supplied>`, a held entry's waiting line is `held` and its withdrawal `withdrawn`) and whether an entry matched. |
| `REMOTE_OSS_ACCEPTANCE_SIGNALS` | The folder the signal files of held entries live in: the harness's `signal(name)` creates `<folder>/<name>` in it, and a held entry whose question ends first records `withdrawn` and gives nothing. |

The extension reads the script at every question, so a test may append entries at any time — they count from the next
question on — and a window's place in the script, its cursor, is the count of its matched record lines other than default
answers, so a reloaded window continues where it left off. A test that needs its own script writes it before it opens the window that
connects, and `appendScript` of `windows/harness.ts` adds entries to the launch's script, atomically, between steps.

## The server lifecycle without the editor

`pnpm test:acceptance:server` runs `server/*.test.ts` in plain Node.js against the same host: the probe, install,
start, lock, kill, uninstall and clean-up of lib-server through the SSH host channel, with a stand-in server built by
the test and copied in with `docker cp`, so it needs no download. `pnpm test:acceptance:real-server` runs the one
file that installs and starts the real VSCodium server for musl (about 125 MB, fetched through the product fixture's
template into a folder of the temporary directory that the run removes): once downloaded by the host, once with the
host's download hosts made unreachable so that the client downloads and copies, and once from the archive the client
kept. It is skipped unless `REMOTE_OSS_REAL_SERVER=1`, which that script sets. In CI it runs when the workflow is dispatched with the `real-server` input set to true, and on the tag of a release.

## The run in VSCodium

`pnpm test:acceptance:vscodium` (on Linux without a display, under `xvfb-run --auto-servernum`) runs the harness in the
pinned VSCodium Insiders build named by `VSCODIUM_RELEASE` in `tools/acceptance.ts`: an exact tag, never "latest",
checked against the release's sha256 before it is unpacked into `.vscode-test/`. The stable VSCodium is below the
engines floor of ADR-0007. A mismatch fails the run with `the VSCodium download does not match its checksum`; bumping
the tag is a reviewed change that also updates both checksums.

The VSIX files are installed with the command-line wrapper in the build's `bin/` folder; the tests run in the build's
own executable, which test-cli starts. test-cli runs once per label, in order:

- `local`: `runner/` in a plain window, with the tests of `suite-local/` bundled into `dist-local/`;
- `remote`: `runner-remote/`, an extension of the workspace kind, in a window on
  `vscode-remote://ssh-remote+harness/home/harness`, with the tests of `suite-remote/` bundled into `dist-remote/`;
- `reconnect`: the same window in a second launch, with `suite-reconnect/`. It compares the host's server with the
  one the `remote` launch kept in the run's folder, so it shows that a new connection reuses the server;
- `agent`, `agent-off` and `x11`: `runner-remote/` with `suite-forwarding/`, in windows on
  `vscode-remote://ssh-remote+agentfwd/home/harness` (`ForwardAgent` with the run's agent socket; `agent-off` on
  `agentfwd-off`, the same alias under another name so that it finds no connection of `agent`, with
  `remote.SSH.enableAgentForwarding` false) and `vscode-remote://ssh-remote+x11fwd/home/harness` (`ForwardX11`). They
  find the server the `remote` launch's session started, and `HARNESS_FORWARDING_CASE` names the case; `x11-noxauth` is
  the `x11` window on the Debian 12 host, which has no `xauth`;
- `failure-<alias>`: one launch per entry of `suite-failure/cases.json`, in a window on
  `vscode-remote://ssh-remote+<alias>/home/harness`, with `suite-failure/`. Its alias fails to connect (the harness
  `ssh_config` has `refused`, `nowhere` and `stranger`), and its window answers from the entry's own script, which the
  harness writes before the launch. The tests check the record.

- `terminal`: the same window with `remote.SSH.useLocalServer` off, which is terminal mode, with `suite-terminal/`.
- `socket`: the same window with `remote.SSH.remoteServerListenOnSocket` on, so the server listens on a socket, with `suite-socket/`. A selection that names it makes `socket-prime` right before it (a part of `socket`, named only): a terminal-mode connect, with `suite-socket-prime/`, that leaves the port-kind server the AC-9 row needs running.

- `slow`: the same window with `suite-slow/` and a development extension of the workspace kind that takes 15 s to
  activate in the remote extension host (`slow-remote/`, which writes `/tmp/acceptance-slow-started` and
  `/tmp/acceptance-slow-done` on the host). A development extension named by a local path never runs on the host, so the
  harness copies the extension into `/home/harness/slow-remote` before the launches (`hostExtensions`) and the launch
  loads it with `--extensionDevelopmentPath=vscode-remote://ssh-remote+harness/home/harness/slow-remote`.

- `client-<name>`: eighteen launches, one per entry of `suite-client/cases.json`, each in a window on
  `vscode-remote://ssh-remote+harness/home/harness` with `suite-client/`. The run writes fake ssh clients into
  `<run>/clients/` before the first launch (`tools/acceptance-clients.ts`); each logs its name and `check`, `options` or
  `connect` to `calls.log`, answers `-V` with the banner of its case and otherwise runs the real `ssh`. A launch sets its
  own `remote.SSH.path`, puts `clients/path` first on `PATH`, and the rows compare `calls.log` with the case. Every
  launch is a fresh resolve: before a launch the run waits 5 s for the connection helper of the one before to end
  (its grace is 5 s) and clears `calls.log`, because a live helper is reused without any check. The launches run in
  every VSCodium run.

- `windows`: a launch with no runner (`kind: 'plain'`). The editor is started plainly, as a user starts it, with no test run in it, a user-data folder of its own (`<run>/user-data-<label>`, so nothing an earlier launch stored reaches it) and the run's extensions folder, which holds our VSIX files and the window agent's; a Node mocha run of `windows/*.test.ts` drives and observes it. See "Several windows".

- `ssh-config`: `runner/` in a local window whose `HOME` is the run's own folder `<run>/home`, with the tests of `suite-ssh-config/` bundled into `dist-ssh-config/`: the F-2203 rows that write the account's SSH configuration file, answered by the launch's own script and record (`ownScript`).
- `config-files`: a plain launch with a `HOME` of its own, `<run>/home` (the test's rows empty it before they run), an empty `SSH_AUTH_SOCK`, and the XDG folders under `<run>/xdg/`, so the editor's own files stay out of the account's folders and the launch's `HOME`; `config-files/*.test.ts` sets `remote.SSH.configFile` through the launch's user settings and reads the back through the host pick, the connects and the log. Its `PATH` starts with `<run>/ssh-bin`, whose `ssh` the run writes before the launch: a pass-through that notes each call's argv in `<run>/ssh-bin/invocations.txt`, one argument per line and a blank line after every call, and then execs the real ssh unchanged, so a row still sees the argv of an ssh that lived only milliseconds; the rows read the notes with `invocationNotesOf` of `tools/acceptance-clients.ts`.

- `secrets`: a plain launch on the Ubuntu 26.04 host (`hostBase`) with a `HOME` of its own, `<run>/home-secrets`, for
  F-2306 AC-27. Its rows log in by keyboard-interactive on the host's two PAM accounts: `twofactor` (`harness-2fa`, a
  password and then a one-time code of the run's secret, `HARNESS_TOTP_FILE`, from `totpCode`) and `expired`
  (`harness-expired`, whose password `start-sshd` marks expired, so the login asks for the current one and a new one
  twice). Some logins succeed and some fail. Then `secretHits` searches the client's and the host's files for every typed
  value and gives the files, never the values. Its host setup gives both accounts the run's password again and expires
  `harness-expired`'s again before each attempt, as a forced change gives it a new one.

- `default-ports`: a plain launch with the renderer helpers, whose settings forward one default port; `default-ports/*.test.ts` opens windows and reads the local end of a port, the window's tunnels (`tunnelsOf`, the agent's `acceptance.agent.tunnels` over `workspace.tunnels`), a setting's default in the window (`settingDefaultIn`) and core's notifications.

- `ssh-core`: a plain launch with the renderer helpers and no setting of its own; `ssh-core/*.test.ts` opens windows on the SSH host and reads the core features of the editor in them (terminals first) through the renderer, F-2508's rows.
- `ssh-killed-12`, `ssh-killed-13` and `ssh-killed-14`: the launch of `ssh-core` for the rows about the server's lifetime after the client's editor ended without closing the connection (F-2413 AC-12, 13, 14); they run the one suite `ssh-killed` and each names its case in `HARNESS_KILLED_CASE`, so that a launch runs one row, which kills the launch's editor tree after connecting a window and goes on against the host alone, as `containers-killed-*` do. The row of case 14 asks the harness for a new editor (`relaunchEditor`) to open the second window.
- `ssh-locks`: the launch of `ssh-core` for the rows about the host's lock files while a window installs from the run's slow download source (F-2408 card B); each row is a window of its own on a fresh host, and the host is looked at once a second until the window has connected.
- `ssh-downloaders`: the launch of `ssh-core` for the rows about a host whose login PATH has neither curl nor wget (F-2402): the account `harness-nofetch`, alias `nofetch`, has a login PATH of its own (`/opt/nofetch/bin`: every program of the host but `curl` and `wget`), and a copy of curl lies in `/opt/fetch-off`, on no account's PATH, for the rows that put it back.
- `ssh-newclient`: the same as `ssh-core` with `remote.SSH.path` naming the pinned OpenSSH client, which `tools/install-openssh` builds once per runner (OpenSSH 10.6p2, checked against its sha256) and the run passes as HARNESS_SSH_CLIENT; `ssh-newclient/*.test.ts` holds F-2109's rows for keywords newer than the runners' own client, and each runs plain `ssh` through the same path. A run that cannot build the client refuses the launch.
- `ssh-newclient-pickers`: the same as `ssh-newclient` (the pinned OpenSSH client through `remote.SSH.path`) with the empty script, which makes Remote - SSH show its real quick picks; `ssh-newclient-pickers/*.test.ts` read their items and the focused one through the renderer: the host-key question of a maintenance command in the wording of OpenSSH 10.2 (F-2412 AC-10).
- `windows-host`: a plain launch with the renderer helpers on a Windows client only, in the platform workflow's Windows job, which starts Windows' OpenSSH Server on 127.0.0.1 with key authentication for the job's account and Windows PowerShell as its shell, and passes its port, user and key as HARNESS_WINHOST_*; the run's ssh_config gets the alias `winhost` for it and `remote.SSH.remotePlatform` names it `windows`; `windows-host/*.test.ts` reaches that host, by plain `ssh` through the run's ssh_config for now and by windows once the product bootstraps a Windows host. A run on another client, or without the server, refuses the launch.
- `ssh-win-bundled`: a plain launch with the renderer helpers on a Windows client only, in the platform workflow's Windows job, with the run's Windows SSH host as `windows-host` has it; its editor has a `PATH` without Git for Windows and a `ProgramFiles` (and `ProgramW6432`) that names an empty folder of the run, so the only ssh the lookup finds is the one under `SystemRoot`, and `remote.SSH.suppressWindowsSshWarning` is `false`, where every other launch of a Windows client has it `true`; `ssh-windows-client/*.test.ts` shows the warning about the bundled client with its button, none with the setting true, and none after the button (#4300).
- `mac-host`: a plain launch with the renderer helpers on a macOS client only, in the platform workflow's macOS job, whose hosted runner already has its own sshd on port 22 with Remote Login on: the job gives the runner's account an ed25519 key and passes the account and the key as HARNESS_MACHOST_USER and HARNESS_MACHOST_IDENTITY (and the port as HARNESS_MACHOST_PORT, 22 when absent); the run's ssh_config gets the alias `mac-self` for the machine itself, `remote.SSH.remotePlatform` names it macOS, and the run's download host also serves the macOS server archive for the machine's architecture. The rows set `remote.SSH.serverDownloadUrlTemplate` to `${HARNESS_DOWNLOADS_LOCAL}/ok/${os}-${arch}/${commit}`, and read the host's processes with `ps` and `pgrep`, the host being the machine they run on; `mac-host/*.test.ts` holds F-2413 AC-27, the grace time of the started server on a macOS host.
- `containers-wsl`: the containers launch on a Windows client only, in the platform workflow's Windows job, whose Docker Engine runs in the WSL distro `Ubuntu-24.04`; `containers-wsl/*.test.ts` shows, with `dev.containers.dockerPath` naming a missing program, that a local window without `dev.containers.executeInWSL` gets the dialog of a machine without Docker, and, with `executeInWSL` true, that a Windows folder reopens in its container from `/mnt/<drive>/...` (F-0411 AC-24, AC-25). The parts leave it out; a run names it.
- `containers-distro-only`: the containers launch on a Windows client only, in the platform workflow's Windows job, with the engine of `containers-wsl` in the WSL distro `Ubuntu-24.04` and nothing of Docker on the Windows side: its editor gets the run's `PATH` without the folder that holds `docker.exe` and not the run's `DOCKER_HOST`; `containers-wsl-distro-only/*.test.ts` shows that with default settings a local window offers Docker in WSL, and Cancel makes nothing in the distro (F-0201 AC-14).
- `containers-wsl-window`: the containers launch with Remote - WSL beside Dev Containers, on a Windows client only, in the group of `containers-wsl` in the platform workflow's Windows job, with the engine in the WSL distro `Ubuntu-24.04` and nothing of Docker on the Windows side (the editor's `PATH` without `docker.exe`, no `DOCKER_HOST`); `containers-wsl-window/*.test.ts` opens a Remote - WSL window on a distro folder whose build fails and reads the failure dialog (F-0410 AC-23, #6024).
- `containers-desktop`: the containers launch on a Windows client only, in the platform workflow's Windows job, whose Docker is Docker Desktop with its WSL 2 engine (its `resources\bin` first on the editor's `PATH`, since the image's own `docker.exe` drives Windows containers); `containers-desktop/*.test.ts` reads the container's `HostConfig.Mounts` for what the product asked of the engine (F-0411 AC-15, AC-31, AC-32, AC-33). The parts leave it out; a run names it.
- `containers-desktop-tr`: `containers-desktop` with workspace trust on and core's startup prompt off, in a group of its own in the platform workflow's Windows job (Docker Desktop's engine replaces the distro's in its job); its suite `containers-desktop-trust` (`containers-desktop-trust/*.test.ts`) reads the requirements dialog F-0206 AC-39 shows after the trust dialog of a reopen, and the daemon figures, NVIDIA runtime and GPU request of Docker Desktop (#5551).
- `containers-dwsl`: the containers launch with Remote - WSL beside Dev Containers, on a Windows client only, in the platform workflow's own Windows job with Docker Desktop and its WSL integration on for the default distro `Ubuntu-24.04` (matched by its exact label, never beside another launch); `containers-desktop-wsl/*.test.ts` opens a Remote - WSL window on a folder of the distro and reopens it in a container (#5944).
- `ssh-agents`: a plain launch with the renderer helpers, AI features off, core's four agent-host keys at their defaults and a home of the run's own (`<run>/home-agents`); `ssh-agents/*.test.ts` writes the SSH files of that home and shows Remote - SSH beside core's own SSH agent hosts from outside, F-2008's rows. It may set `remote.SSH.configFile` itself.

- `ssh-askpass`: a plain launch with the renderer helpers, `SSH_ASKPASS` naming the run's own program (`<run>/askpass-bin/answer`, which answers from rules a row writes and records its calls) and the run's `ssh` stand-in first on `PATH`; `ssh-askpass/*.test.ts` opens windows on the password hosts and shows what the extension does with the user's askpass program, F-2309's rows. It may set `remote.SSH.configFile` itself.

- `ssh-containers`: a plain launch with the renderer helpers, Dev Containers installed beside Remote - SSH, and the run's registry and templates; `ssh-containers/*.test.ts` opens windows on the SSH host and runs Dev Containers' commands in them, which edit a configuration where it lives (F-0807's rows). It is in the `containers` group.
- `ssh-containers-engine`: the same launch with an SSH host that is also an engine (`sshEngineHost()`, the run's `engine-host` alias) and an editor whose `PATH` holds the SSH client and no `docker` and which has no `DOCKER_HOST`; each row asserts that first (`editorEngine()`), so a container that starts can only have come from the host's own engine (card #4327).
- `ssh-containers-exec`: the same on the CLI-source editor, so that its windows have the exec server that Explore a Volume reaches the host's Docker by (card #4890); named only, as `cli-path`, and made by CI's parts and the nightly.

- `no-proposals`: the same without the proposed API.

- `terminal-pick`: a plain launch with `remote.SSH.useLocalServer` off and no stored `remote.SSH.remotePlatform`; the test answers the platform pick with Linux and a window on `harness` connects and stores the platform.

- `add-host`: an explorer launch (Remote Explorer installed, a debugging port) whose editor has `HOME=<run>/add-host-home`, so the user file that "Remote-SSH: Add New SSH Host..." writes is the run's own; `add-host/add-host.test.ts` answers the input, the file pick and the notice from the script, sets `remote.SSH.configFile` to `''`, and reads the written file, the window's tabs and the explorer's hosts view (F-2204's rows).

- `explorer`, `explorer-alone`, `explorer-trust`, `explorer-home`, `explorer-rows`, `explorer-folders`, `explorer-no-proposals` and `explorer-standdown`: plain launches with Remote Explorer installed in an extensions folder of their own and a debugging port (see "Reading the window"); `explorer-alone` starts with Remote - SSH disabled, `explorer-trust` with workspace trust on, so a new folder window is in Restricted Mode, `explorer-home` with the run's own HOME (`<run>/home`), where its rows write the user's SSH configuration, with Remote - SSH's real pickers and core's dialogs drawn in the window, `explorer-rows` with the view's own rows (activation, the hosts of a file, Refresh and SSH windows) apart from `explorer`'s gate rows, whose Connect in Current Window reloads the launch's window, `explorer-folders` with the recent folders under the host rows (Remote - SSH's folder history as the view shows it; each row names its folders with a prefix of its own, because the history of a run outlives a row), core's dialogs drawn in the window and Remote - SSH's real pickers, `explorer-no-proposals` without the proposed API, and `explorer-standdown` with a stand-in carrying the reference Remote Explorer's id, so the explorer meets it at its first activation.

- `explorer-stand-in`: an explorer launch whose Remote - SSH is a stand-in with code (`tests/acceptance/fixtures/stand-ins/remote-oss.remote-ssh/`, copied over the installed extension of that id). It registers the companion's commands, and a row sets how each call ends with `setStandInModes` (`windows/harness.ts`), which writes `<run>/stand-in-mode.json`; the stand-in reads the file at each call.

- `trust` and `trust-terminal`: plain launches with workspace trust on and a debugging port, and no extension of their own (see "Trust" under "Launches"); `trust-terminal` turns `remote.SSH.useLocalServer` off and names the host's platform.

- `web-ui` and `web-ui-trust`: plain launches with a debugging port and a recording `xdg-open` first on the editor's PATH; the suite writes it into `<run>/browser-bin` and reads the addresses it was asked to open from `<run>/browser-urls` (`windows/web-ui-support.ts`), for the rows of Open Web UI. `web-ui-trust` has workspace trust on and core's startup trust prompt off, so a window opens in Restricted Mode and silent. A terminal-mode connect in it (`remote.SSH.useLocalServer` off) waits on core's trust question before its login terminal starts, and fails when nothing answers within the connect timeout, so its rows connect only through the local server.
- `containers`, `containers-standdown`, `containers-no-proposals`, `containers-trust`, `containers-nodocker`, `containers-user-cli`, `containers-user-engine`, `containers-user-shell`, `containers-agent`, `containers-agent-none`, `containers-agent-dead`, `containers-explorer`, `containers-ports`, `containers-features`, `containers-shutdown`, `containers-view`, `containers-podman`, `containers-context`, `containers-env-host`, `containers-env-ctx`, `containers-env-socket`, `containers-ports-ctx`, `containers-git`, `containers-display`, `containers-index-broken`, `containers-index-down` and `containers-index-proxy`: plain launches with Dev Containers installed in an extensions folder of their own and a debugging port (see "Dev containers" under "Launches"); `containers-git` has a home of its own (`HOME` and `XDG_CONFIG_HOME` are the run's `git-home`), where its rows write the host's Git configuration that a connection copies into the container; `containers-standdown` has a stand-in carrying the other Dev Containers extension's id, `containers-no-proposals` starts without the proposed API, and `containers-trust` starts with workspace trust on and core's startup trust prompt off, so a folder opens untrusted and silent, `containers-explorer` also installs the Remote Explorer, for the rows on the two extensions' views side by side, and `containers-ports`, as `containers` is, is for the rows that read core's Ports view, `containers-features`, as `containers` is, for the rows of a build with Features (F-0414), which use the run's own Features and so run on the Alpine image the harness's server needs (the rows of `build-ghcr.test.ts` pull `java`, `node` and `python` from ghcr.io, so they are the only rows of the suite that need the network at row time, and run on the glibc image), and `containers-shutdown`, as `containers` is, for the rows of the shutdown helper that stops a container after its windows close, `containers-view`, as `containers` is, for the rows of the Dev Containers view, which empty the run's daemon of its containers, the run's host and registry included, so it is the table's last launch and a selection that names it runs it last, and `containers-killed-23`, `containers-killed-35` and `containers-killed-43` run the same `containers-killed` suite, each naming its killed case in `HARNESS_KILLED_CASE`, so that a launch runs one row and kills the launch's editor last; `extensionpack` is, as `containers` is, a plain launch with Dev Containers installed, and Remote - SSH, and then the extension pack, each from its VSIX, with `VSCODE_GALLERY_SERVICE_URL` and its siblings pointed at a closed port, so that the Extensions view has no gallery data (a search there answers "Error while fetching extensions"), and, its row on the pick answering core's external-link prompt in the window, core's dialogs drawn in the window (`window.dialogStyle: 'custom'`); `extensionpack-partial` installs the pack and Remote - SSH without Dev Containers, for the row on a pack with a member that is not installed and no gallery to fetch it from; `extensionpack-german` is the same launch started with `--locale=de` and no language pack, for the row on the pack's strings in a display language it has no translation for `extensionpack-lp-de` and `extensionpack-lp-hu` start it in German and in Hungarian with a fixture language pack of the suite (`tests/acceptance/extensionpack-language/fixtures`: an extension of publisher `remote-oss-test` that contributes the language and translates nothing, packaged at preparation and registered the way a running editor registers one), for the row on the pack's strings under an active language pack; no Microsoft language pack is installed; the three `containers-index-…` launches, as `containers` is, are for the wizard's rows when the template catalogue cannot be had: their `REMOTE_OSS_TEMPLATE_INDEX` names the download host's `broken-index.json` (an index that does not parse) or `unreachable` (a connection dropped before any answer), through the launch's own `environment`, which resolves `${HARNESS_DOWNLOADS_LOCAL}` as the settings do; `containers-index-proxy` names `http://catalogue.invalid/templates/devcontainer-index.json`, an address no resolver knows, so that its rows show whether the download follows the `http.proxy` setting: they run a proxy of their own that tunnels a `CONNECT` for that host to the download host.
  The three `containers-agent` launches build a container of their own from the run's image with `apk add openssh-client-default`, so their rows need the network, as the build-ghcr rows do.

Every label runs even when an earlier one fails, and the run fails when any does. The tests run in the window's
local extension host, also in a window on `ssh-remote`: they see the host through the editor API and `onHost`, and
they start in a window whose connect failed. `HARNESS_EDITOR` (`vscode` or `vscodium`)
and, for VSCodium, `HARNESS_VSCODIUM_EXECUTABLE` join the harness variables. In CI the job `acceptance (VSCodium)` runs
when the workflow is dispatched with the `vscodium` input set to true, and on the tag of a release.

### The record and the log

With `REMOTE_OSS_ACCEPTANCE` set, the extension also writes display-only lines to the record, in the order the calls
happen: a `progress` line with the title of each progress message (no `details`), then one line per update of its
message, with `details` true or false as the message carried the details link. `recordLines(surface?)` of
`suite/harness.ts` reads them. `REMOTE_OSS_ACCEPTANCE_LOG` names a file the log channel's lines are appended to, after the
logger's secret masking: `<run folder>/<label>-log.txt` for each VSCodium launch and `<run folder>/log.txt` for the
VS Code run. `connectionLog()` reads it, without the time stamps. `REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG` names the same
for Dev Containers' log, `<run folder>/<label>-containers-log.txt`, for each launch that installs it; `containersLog()`
reads it and `containersLogSince(mark)` reads the lines after a count taken earlier. Nothing of this exists when the
switch is unset.

### Several windows

The launches above run their tests in a window of the editor. A test cannot open a second window from there: a window
it opens would run the launch's tests again, and the end of any such window's run, also by a reload or a close, ends the
editor. A launch with no runner leaves that mode: `kind: 'plain'` in `acceptance-launches.ts` starts the editor with no
`--extensionTestsPath` and no `--extensionDevelopmentPath`, so every window shares one main process, one profile and one
settings file, as users have them (`globalState` and Global settings writes are the same for all windows). The harness
packages the window agent into a VSIX (`tools/acceptance-plain.ts`), installs it with ours, starts the editor on the
launch's own script, record and log files, runs the tests of the launch's folder under Node, and then stops the editor
and everything it started.

The window agent (`window-agent/`) is the only test presence in the windows. Three rules: it does nothing unless
`REMOTE_OSS_ACCEPTANCE_WINDOWS` is set; it lives only under `tests/` and never goes into a product VSIX; and a test
asks it for everything a user does to a window. The run sets the variable for every launch of a VSCodium run, pointing
it at the launch's own pid folder, `<run folder>/<label>/agent/pids`, so each launch's windows keep their own agent
files and two launches never mix their windows. The agent appends `activated`, `deactivated`, `accepted`, `done`,
`failed` and `state` events to `<run folder>/<label>/agent/<name>.events.jsonl`, and polls `<name>.commands.jsonl`
every 200 ms for `{id, command, args}` lines it has not accepted yet, so a command written while the window starts or
reloads is not lost. The deactivation is reported once, by the first of the extension's deactivate or the process's
own end that reaches it, so a window the harness ends still reports it. Its own commands are
`acceptance.agent.openWindow(uri)`, `acceptance.agent.writeFile(name, text)`, `acceptance.agent.openUntitled(content)` (opens an untitled editor holding `content`, which makes it dirty) and `acceptance.agent.state()`, whose report lists the uris of the documents with unsaved changes in `dirtyDocuments`; an
`openWindow` whose uri names an authority but no folder opens an empty window on it, the way the connect commands do,
and one with a folder opens a folder window.

A window's name is the last segment of its first folder's path, or a claim for a window with none. At every
activation, a window without a folder claims the first free name of its launch, `local` then `empty-1`, `empty-2`, …,
by creating the launch's claim file for it exclusively, and a window with a folder keeps its folder name and claims
nothing. The claim file stays for the launch's life, so a reloaded empty window comes back under the next free name,
and the rows that script an empty window do not reload it. The agent writes the name it has to the launch's pid file
for the window's process, `<pids>/<pid>`, rewriting it at every activation so a reused process id never carries the
name of the window that ran in it before.

The pid file is the one source the window's own product extension reads: when the launch's variable names a pid
folder, the remote-ssh extension's script and record name the window from the file, polled every 50 ms until a 10 s
bound, and a window whose file has not arrived shows as `unclaimed-<pid>` in the record. The agent activates on
startup and, on a remote window, when the window resolves its authority, so the file is there well before the bound;
in the measured run it was written 16 ms before the window's first record line. An empty window on a remote authority
has no folder to name it, and the editor API has no name of the authority a window is on, so the extension writes the
authority its resolver resolves to `<pids>/<pid>.authority`, and the agent's `state` reports it.

`windows/harness.ts` has the Node helpers: `openWindow(alias, folder)`, `inWindow(name, command, ...args)` (resolves on
`done`, fails on `failed`), `reloadWindow(name)` (resolves on the next `activated`; the reload command's own `failed` is
ignored, since its extension host may end first), `closeWindow(name)` (resolves on `deactivated`), `windowState(name)`,
which re-asks a remote window until its authority has arrived, `windowEvents(name)`, `recordLines(surface?, window?)`
and `scriptEntries(entries)`, which writes the launch's script for the windows that activate after the write. For the script and its held entries: `appendScript(entries)` (adds them to the launch's script atomically, so an adapter reading mid-write sees the old list or the new one), `signal(name)` (creates the run's signal file of that name; `never` is refused, the reserved name of an answer that must never come), `heldLines(window?)` (the record's waiting lines), `acceptedPasswords()` (the host's `Accepted password` lines for `harness-pw`, read from both of the container's streams, since sshd logs to its stderr with `-e`) and `hostPassword()` (the run's bare password, from `HARNESS_PASSWORD_FILE`).For the
empty windows: `emptyWindows()` lists the names their agents have activated with, in the order of their numbers,
`nextEmptyName()` the name the next empty window will claim, and `nextEmptyWindow(action)` runs `action` and resolves
with the one empty window it opens once that window's agent has activated, failing when it opens none or more than
one. `windowNameOrder(name)` measures the order the window's name reached its adapters: the milliseconds between the
window's pid file and its first record line, the row that opens the first empty window logs it. Every wait is bounded
at 60 s and fails naming the window and the event. The record's lines name the window that wrote them and carry the
time of their writing, and a script entry may name the window that answers it. The `hostPick` and `filePick` lines
record the pick's placeholder as the question, the answer taken or `dismiss`, and `items`, the labels the pick
showed, so a row reads the hosts and the fixed rows from the record. The run's folder is named after the run's id, so
that `acceptance:clean` ends an editor a killed job left behind.

### Reading the window

The explorer launches install Remote Explorer and its proposed API into `<run>/extensions-<label>`, so no other launch
has it, and start the editor with a debugging port that only the run reads (`--remote-debugging-port=0`; the editor
writes the port it chose into the launch's user-data folder). Each window's title is its folder name in brackets, `[]` for a
window with none. `windows/renderer.ts` finds a window's page by that title and, over the Chrome DevTools Protocol,
reads a view's rows (`viewRows`) and clicks a row's inline action (`rowAction`) or a view's title action
(`titleAction`), as a user does. A test shows the view first with its focus command. The selectors read the workbench
of the run's pinned VSCodium build; the smoke rows of `explorer/renderer.test.ts`, on the editor's own file explorer,
show a change there first. Nothing in a product package exists for it.

### Launches

`tools/acceptance-launches.ts` holds the table of launches, in the order the run makes them, and nothing else lists
them: the labels, the configurations and the bundled suites all read it. Every runner launch's window stays open 2 s
after its last row, because the editor crashes on exit when it closes within moments of a connect. A launch has these
fields:

| Field | Meaning |
|---|---|
| `label` | the test-cli label: lower-case letters, digits and hyphens |
| `runner` | `runner` (a local window) or `runner-remote` (a remote one) |
| `suite` | the folder under `tests/acceptance`, bundled into `dist-<name without "suite-">` |
| `folderUri` | the window's folder; none for a local window |
| `settings` | merged over the run's base settings, for this launch only; the base settings are written again before a launch without any |
| `environment` | added to the extension host's environment for this launch only; a key of the launch overrides the harness variable of the same name |
| `ownScript` | the launch answers from its own `<label>-script.json` and `<label>-record.jsonl` |
| `hostSetup` | commands the run runs on the launch's own host container (the harness host's, or its `hostBase`'s), as root, before each attempt of the launch, in order; a command started with `detach` does not block the attempt |
| `extraExtensions` | further development extensions, folders under `tests/acceptance`, loaded after the runner in the local extension host |
| `hostExtensions` | development extensions that run in the remote extension host: folders under `tests/acceptance`, copied into the host's home folder before the launches and loaded from there |

**Trust.** Every runner launch runs with workspace trust off: test-electron adds `--disable-workspace-trust` to the
editor's arguments whatever the launch's own are. The `trust` launches are plain launches, which start the editor
themselves, so they leave the flag out (`workspaceTrust`). The window agent declares that it supports untrusted
workspaces, so it runs in Restricted Mode too and reports `trusted` in its state (`isTrusted`). Rows read and answer
core's trust dialogs with `dialogOf`, `waitForDialog` and `answerDialog` of `windows/renderer.ts`. Each row opens a
folder of its own, so no trust decision carries over from another row.

**Dev containers.** The containers launches install Dev Containers into `<run>/extensions-<label>`, draw core's
dialogs in the window (`window.dialogStyle: 'custom'`) where `windows/renderer.ts` reads them, and download the server
from the run's download host (`remote.serverDownloadBaseUrl`). Before them the run removes the dev containers and
images another run left more than two hours ago (by the label `remote-oss.acceptance.devcontainer` and the run label),
then builds the run's dev container image from `tests/acceptance/devcontainer-image` (`HARNESS_DEVCONTAINER_IMAGE`).
Every dev container a row creates carries the run's labels (`HARNESS_RUN_ID`), so the run's clean-up removes it and its
image. The run never removes the `vscode` volume: every dev container on the engine shares it, a developer's own
included. `containers-standdown`'s stand-in is a manifest only, with no code and no contribution, written into that
launch's extensions folder before it starts and removed with the run's folder; it's never packaged or committed.
`notifications` of `windows/renderer.ts` reads the toasts on screen and `notificationCentre` the notification centre,
which it opens: core doesn't always raise a notice that comes beside its own failed-resolve error as a toast, so a
row that must find such a notice reads the centre.

The rows that stop, pause or remove the container of a connected window (`containers/reconnect.test.ts`) leave the
window about five seconds after the connect first. Core's remote status listener draws no dialog for a permanent
failure that comes in about the first second after the window connects, whatever the extension answers (measured in
card containers-61: the dialog came in 0 to 3 of 5 stops made at once, and in 12 of 12 made from two seconds on, while
the extension's answer was the same in all of them).

Two facts about the dev container CLI (version 0.89.0, Docker 29.9.1) that the ports rows rely on, measured in card
tooling-56:
- `devcontainer up` with `"appPort": [18741, "18742:8742"]` publishes `18741/tcp` on `127.0.0.1:18741` and `8742/tcp`
  on `:18742`, on all interfaces. The CLI already applies the rule for `appPort`, so no `--override-config` pre-pass is
  needed.
- After `forwardPorts` is edited from `[3000]` to `[4000]` on a running container, `read-configuration --container-id
  <id> --include-merged-configuration` gives `mergedConfiguration.forwardPorts` `[3000]`, the container's
  `devcontainer.metadata` label, while the configuration says `[4000]`. The merged configuration is the list as it was
  when the container was built.

**The Ports view.** `windows/renderer.ts` reads core's Ports view, a table: `portsRows` gives each row's Port column,
forwarded address, running process, origin, icon (the row icon's codicon class) and hover, and `portRowActions` the
titles of a row's inline actions and of its context menu's items. A table that overflows is read from its top, a
viewport at a time, by wheel steps dispatched on a row (the table scrolls by its own scrollable element, not by the
DOM's `scrollTop`). Show the view first with `~remote.forwardedPorts.focus`, which core registers only once the view
exists, so wait for it in `commandsOf`. The forwarded-ports status item reads with `statusItem(name,
'status.forwardedPorts')`. `listenIn(containerId, port)` starts a listener in a container, with busybox's `nc`, and
gives the function that ends it. "Forward a Port" is `remote.tunnel.forwardCommandPalette`, answered in its input box
with `answerInputBox`.

**Choosing launches.** `--launches` takes `all` (every launch that isn't named only), `none`, or a comma list of
entries, applied in turn:
- a label, or the name of a launch run in parts (`containers`), which makes every part;
- `all`;
- `@<group>`, every launch of a group, named-only ones included;
- `!` before any of these, which takes out what the entries before it put in.

The launches are made in the table's order whatever the order of the entries. Every launch is in one group, computed
from the table (`launchGroupOf`):
- `genuine`: the genuine client;
- `containers`: installs Dev Containers;
- `explorer`: installs Remote Explorer and not Dev Containers;
- `hosts`: the ports, install and platform cases;
- `ssh`: every other.

An entry that names no label or group fails, listing both.

The longest launch, `containers`, runs its suite in two parts of about an hour each, `containers-a` and `containers-b`.
Each lists its test files (`files`, base names in the suite folder): `containers-a` from the start of the alphabet to
`rebuild-virtual.test.ts`, `containers-b` the rest. A tools row checks that the two lists are disjoint and together
are exactly the folder's `*.test.ts`, so a new file fails it until it's in one part. Both name `containers` as the
launch they're parts of (`partOf`): `--launches containers` makes both, and `!containers` takes both out. Each part has
its own user-data folder, so a file never relies on what a file of the other part left. The backstop splits across five
runners this way:

    node tools/acceptance.ts --editor vscodium --launches @ssh
    node tools/acceptance.ts --editor vscodium --launches containers-a
    node tools/acceptance.ts --editor vscodium --launches containers-b
    node tools/acceptance.ts --editor vscodium --launches @containers,!containers
    node tools/acceptance.ts --editor vscodium --launches @explorer,!explorer-folders
    node tools/acceptance.ts --editor vscodium --launches explorer-folders
    node tools/acceptance.ts --editor vscodium --launches @hosts

`@ssh,!terminal` is the ssh group without one launch.

To add a launch: add a row to `launchesOf` and put its tests in the suite folder it names. A runner suite's folder goes
in `tests/acceptance/tsconfig.json`'s `include`. A plain suite has a `tsconfig.json` of its own, which goes in the root
`tsconfig.json`'s `references`; eslint finds it by itself, since typescript-eslint's project service lints each file
with the `tsconfig.json` that includes it. Either kind's test files go in the entries of `knip.jsonc`.

### Ports cases

The ports cases of `suite-ports/cases.json` prove F-2409 end to end: one launch per case, `ports-<label>`, a window on
the case's authority (`harness` by default, `harness@127.0.0.1` for the `address` case), the case's settings over the
run's base, `HARNESS_PORTS_CASE` naming the case for the window, its own script and record, and its host setup. They
come after every other launch, in the file's order, and a launch's host setup runs before each attempt of it, in
order, as root in the host container. The setup of a case, in this order, is: free the ports a holder holds
(`pkill` on the `nc` pattern, the brackets kept from matching the `sh -c` that runs it); free the server, unless the
case keeps it, and wait for it to be gone; then per held port, start a BusyBox `nc -lk … -e /bin/true` holder on
`127.0.0.1` (it keeps listening after each connection, so the server's port test, which listens to probe, finds it
busy) and wait until `netstat -ltn` shows it. The harness writes the ports script for every case before the first
launch: dismiss the connect's dialog and its pick of actions. A connected case leaves it unused, which is no
failure.

### Platform cases

The platform cases of `suite-platform/cases.json` prove F-2206 end to end: one launch per case, `platform-<label>`, after
the ports cases, with `HARNESS_PLATFORM_CASE` naming the case, a window on the case's authority (`harness` by
default; `harness@harness` for a typed user and host, `mute` for the host whose login shell does not answer the probe),
the case's settings over the run's base (`remote.SSH.useLocalServer` off for terminal mode; the stored
`remote.SSH.remotePlatform` and `remote.SSH.windowsRemotes` of the case), and its own script and record. A case's
`after` says what the settings file holds of `remote.SSH.remotePlatform` once the connect has ended: `absent`,
`unchanged`, the entries written (keys in that order) or `bytes` (the file as the launch wrote it). The case with a
`settingsTail` gets a syntax error after its last member, with no comma before it, so the editor reads the members
before it.

### Install cases

The install cases of `suite-install/cases.json` prove F-2403, F-3902 and F-2405's download modes end to end the same
way: one launch per case, `install-<label>`, after the ports cases, with `HARNESS_INSTALL_CASE` naming the case. Both
suites are host-case suites (`HOST_CASE_SUITES` in `tools/acceptance-launches.ts`): a case may keep the server
(`keepServer`), keep only its files (`keepFiles`), add host commands (`setup`) and give its own script (`script`,
default: dismiss the dialog and its pick). An install case that keeps nothing also removes
`/home/harness/.vscodium-server-insiders` and `/tmp/srv`. A case's settings may name the download host's bases as
`${HARNESS_DOWNLOADS_HTTP}`, `${HARNESS_DOWNLOADS_HTTPS}`, `${HARNESS_DOWNLOADS_LICENSED}` and
`${HARNESS_DOWNLOADS_LOCAL}`; the run puts them in when it writes the launch's settings, and leaves the product's own
`${…}` placeholders as written. The same names, and `${HARNESS_DOWNLOADS_PORT}` (the download host's port), are put into a
case's `setup` commands: the cases `host-404-fallback` and `host-junk-fallback` start a relay on the host's loopback
(`nc -lk -p <port> -e nc downloads <port>`) so that one template URL, on the client-only base, reaches the download host
from both sides; the download host's `hostrefused` and `hostjunk` sources answer the host's `wget` or `curl` with a 404 or
with junk and any other client with the archive. Before each launch the run notes how many requests the download host has logged, in
`<run>/<label>-requests-start`, so `downloadRequests()` of `suite-install/install.ts` reads only the case's own. The
host's downloaders send a `Wget` or `curl` user agent, and the editor's download doesn't.

A case with `cliStandIn: true` (`local-exec-cli`, F-2405 AC-8's exec half) starts the run's CLI-source copy of VSCodium, whose
`product.json` names `cliDownloadUrlTemplate` on the download host (`tools/acceptance-cli-editor.ts`), and the download host
serves under `/cli/<os>-<arch>/<commit>/` a stand-in archive of the editor's CLI that the run makes: a gzipped tar of one
script that fails, with no pin and no token, so the case runs in the gate. The copy's template names the client's loopback
(`HARNESS_DOWNLOADS_LOCAL`) there, which the client resolves and the host's downloader cannot reach, and the case sets
`remote.SSH.localServerDownload` to `always`, so the client itself fetches the archive. The case's rows check that the
client asked once for the CLI of the host's platform and of the copy's commit (`HARNESS_CLIENT_COMMIT`), and that the
archive's file was run from the server folder under its commit-keyed name: the stand-in writes the path it was run as to
`/tmp/stand-in-cli-ran`, since the install removes the file of a CLI that fails; the file in the archive is named by the product's `applicationName`, which the install unpacks the CLI by, and a run whose editor names another is refused. The stand-in is no CLI, so
the case's outcome is `any`. Where a run also
names the `cli-path` launch, whose pins give real CLI archives for the host's downloader, the copy's template names the host's own base (`downloads`) and the host serves those archives for the platforms they cover.

The `cli-licence` launch starts a licence copy of the editor in a folder of its own (`<run>/licence-editor`): the CLI-source
copy that also lists licence lines of the run's own (`serverLicense`, a placeholder that says it is no publisher's) and names
their terms on the download host (`serverLicenseUrl`, the run's `/licence/terms` page), with the client's loopback as its base
and no CLI archive ever asked for. Its script is empty, so the licence dialog is the real one, drawn in the window, and its row
answers it with Accept and Continue as a user does; a server the setting sends to the download host is then one whose terms
the user must accept first (rule 11 (ii)). The launch marker `fixtureLicence` is what lets that suite accept the licence
outside the genuine group (the gate of D-104), and no launch may carry it beside `publisherDownloads`, the VS Code client or a
genuine launch. The `cli-path` copy has no licence lines and its suite never accepts one.

A case that keeps what an earlier connect left (`keepServer`, `keepFiles`) names a primer in `needs`: the case listed right
before it with `primer: true`, whose connect makes that state. The primer's launch is `named only` and a part of the
case's launch, so a selection that names the case runs the primer right before it, and none runs the primer alone; the
primer's one row is its own connect, tagged with no criterion. The three pairs are `install-present`,
`install-present-stopped` (a primer that installs and connects) and `install-repaired` (a primer whose install fails and
leaves its files). Each pair passes on a fresh host, whatever ran before.

A launch with host setup also waits the helper's grace before it starts: the helper of the previous launch outlives
its window by `HELPER_GRACE_MILLISECONDS` of the extension, and a live one would be reused by the resolve without any
check. The run's `FRESH_RESOLVE_WAIT_MILLISECONDS` is that grace, and a unit row keeps the two equal. The cases need
the wait: F-2409 AC-3 names "no live connection from the client to the host", and `reuse` keeps its range's server on
the host while its connection is still fresh.

When the run writes a launch's settings, it writes the same bytes to `<run folder>/<label>-settings.json`, and a row
compares the user settings file the window read with that copy (F-2409 AC-17).

The rows read back what the connect left on the host: `serverPort()` is the local port of the one `LISTEN` line of
`netstat -ltnp` whose program is `node` (as `harness`, BusyBox `netstat -p` names only the user's own processes, so a
root's holder shows `-`); `listenAddress(port)` is the address of the `LISTEN` line that ends in `:<port>`, undefined
when there is none; `containerAddress()` is the host container's own address; `reaches(address, port)` is a
`net.connect` bounded at five seconds. The log has no line with the port: nothing writes F-2003's "Remote server
listening on port" line yet.

## The run's registry

A launch with `registry: true` (today `containers`, `containers-ports` and `containers-features`) makes the run start a registry of its own before its
launches: the pinned `registry:2.8.3` image, by tag and by the digest of its index (`REGISTRY_IMAGE` in
`tools/acceptance-registry.ts`), on a loopback port of the host, waited for until `GET /v2/` answers 200. Its address
(`127.0.0.1:<port>`) is the variable `HARNESS_REGISTRY`; a run with no such launch starts none and sets no variable.
The registry holds only what a row pushes to it, and nothing public is pushed. It carries the run's label and the dev
container label, so the run's clean-up and the stale sweep remove it with its anonymous volume (`docker rm --force
--volumes`), also after a killed run.

## The run's templates

A launch with `templates: true` (today `containers` and `containers-features`) makes the run start its registry, as `registry: true` does,
and publish templates into it before its launches (`tools/acceptance-templates.ts`):
- **Three of the specification's templates**, the smallest the rows need: `alpine`, `docker-existing-dockerfile` and
  `docker-in-docker` (`MIRRORED_TEMPLATES`; the last is the template F-0801 AC-40 applies). Each one's single layer is
  fetched anonymously from `ghcr.io` by its digest, checked and kept in `.vscode-test/templates/`, as the server archive
  is. The layers are never committed and never in a VSIX.
- **Four of our own** (`tests/acceptance/fixtures/templates/custom/src/`), all on the pinned `alpine:3.22`, because the
  `alpine` template's image (`mcr.microsoft.com/devcontainers/base:alpine…`) is about 1 GB:
  - `mini`: one option (`greeting`) and one optional file. Rows that only build a container use it.
  - `options-lab`: one option of each shape (a strict `enum`, `proposals`, a plain string, two booleans, one boolean with
    no description), `optionalPaths` `zeta.txt`, `docs/*`, `alpha.txt` in that non-alphabetical order, files under
    `docs/` and a `README.md` and `NOTES.md`. For the options stage (F-0803) and the optional-files stage (F-0805).
  - `paths-free-lab`: one `enum` option and no `optionalPaths`. For a template with options and no optional files.
  - `bare-lab`: no options and no `optionalPaths`. For a template with neither.
- **Eight Features of our own** in two collections. The collection `remote-oss-run/features` is published, from the
  Feature folders of `tests/acceptance/fixtures/templates/custom-features/src/` (a `devcontainer-feature.json` and an
  `install.sh` that writes its environment to `/usr/local/share/remote-oss-run/<id>.env`), so a row can build with
  them: `lab-options`, with five options (two booleans, one with no description, an `enum`, `proposals` and a string),
  and `lab-plain`, with none; `lab-depends-e`, with none, and `lab-depends-a`, which depends on it (its
  `dependsOn` names `${registry}/remote-oss-run/features/lab-depends-e:1`, and the publish writes the run's registry
  into a copy of the folder first); and `lab-advised`, which the run's control manifest advises against. The collection
  `remote-oss-community/features`, a second owner, is only listed
  (`custom-community-features.json`; nothing builds it): `add-community`, `Add Community Tool` and `Adobe Community
  Kit`, whose labels sort differently without regard to case than by code unit (F-0804's sort); the description of `Adobe Community Kit` is longer than a quick pick is wide (F-0804's cut second line). Two more collections are only listed too: one whose repository is not on github.com (`custom-elsewhere-features.json`: `elsewhere-tool`, and `elsewhere-bare` with no description), and one under the look-alike owner `devcontainers-extra` (`custom-extra-features.json`: `extra-tool`), for F-0804 AC-2's owner, badge and second line. For the Features stage
  (F-0804, F-0803, F-0414).

The CLI the package bundles publishes the templates, the mirrored ones as `devcontainers/templates` and ours as
`remote-oss-run/custom`, and our Features as `remote-oss-run/features`. The run's index, written to `<run>/downloads/templates/devcontainer-index.json`, is the
pinned snapshot `tests/acceptance/fixtures/templates/devcontainer-index.json` with every `ghcr.io/devcontainers/templates/`
id moved to the run's registry, plus a collection of our templates and the collections of our Features (`<registry>/<namespace>/<id>`, each with its
repository, which gives the owner a Feature list shows).
- **The snapshot** is a cut of the public index (`tools/trim-template-index.ts`): the
  `ghcr.io/devcontainers/templates` collection's metadata and the Features `common-utils`, `docker-in-docker`, `git`,
  `node` and `python` of `ghcr.io/devcontainers/features`, each collection with its source information and nothing
  else. It holds no other owner's metadata, whose licence we can't vouch for. The mirrored Features keep their
  `ghcr.io/devcontainers/features/…` ids, and no row builds with them. Its folder holds the specification's MIT
  `LICENSE` and `SOURCE.md` (the URL, the date and the full file's digest). It's test data, under `tests/` only.
- **The variables:**
  - `HARNESS_TEMPLATE_REGISTRY` is the registry as the templates' ids name it, `localhost:<port>`;
  - `REMOTE_OSS_TEMPLATE_INDEX` is the index's URL on the download host. It is harness-only: the product reads it only
    when `REMOTE_OSS_ACCEPTANCE` is `1`;
  - `REMOTE_OSS_CONTROL_MANIFEST` is the run's control manifest on the download host, beside it, for the product's own
    copy (card containers-94). The dev container CLI reads `control-manifest.json` from its cache folder
    (`<temporary folder>/devcontainercli-<user name>` on Linux, `<temporary folder>/devcontainercli` elsewhere) while
    the file is under five minutes old, so a row that needs the run's manifest in the CLI calls
    `seedControlManifest()` (`windows/control-manifest.ts`) and `removeControlManifest()` after. The manifest is
    `tools/acceptance-control-manifest.ts`: a disallowed Feature with a documentation address and one without, and an
    advisory for `lab-advised` 1.0.0 fixed in 1.0.1.
- **A row's clean-up removes the registry** with every other container of the run (`clearEarlierRows`), so the Dev
  Containers views of later rows list no container but their own. A row that needs the templates calls
  `runTemplatesReady()` (`windows/run-templates.ts`) first. It starts the registry again on the same port, which the
  index's ids name, and publishes the templates into it again from the run's cache, with no network.

Measured on CLI 0.89.0, on 2026-10-20:
- **Plain HTTP is used only for `localhost:<port>`.** `templates publish` to `127.0.0.1:<port>` fails with a TLS error
  (`wrong version number`), while the same registry as `localhost:<port>` works ("Sending as plain HTTP request"). So
  the templates name the registry that way and it needs no TLS.
- **`templates apply` and `templates metadata` have no `--log-format`.** `apply` prints one JSON line on stdout,
  `{"files":["./.devcontainer/devcontainer.json", …]}`, and its log as text on stderr. A missing template exits 1 with
  stdout empty. `metadata <id>` prints the template's metadata as JSON on stdout.
- `apply` leaves out `devcontainer-template.json`, `README.md` and `NOTES.md` by itself, and writes the optional files
  unless `--omit-paths` names them.
- **The published index** (`https://containers.dev/static/devcontainer-index.json`) is `{"collections":
  [{sourceInformation, features, templates}]}`, and each template's `id` is its full OCI reference.

## Cutting the host's network

`cutNetwork` and `restoreNetwork` of `tools/acceptance-network.ts` (each takes a command runner and the container id) make the host's network fail the way a lost network does. The host container runs with
`NET_ADMIN`, and the image has `iptables`: a cut inserts two rules inside the container, as root through `docker exec`,
that drop the packets of port 22 that arrive and those that leave, and a restore deletes them. An `ssh` session open
across the cut sees no reset and stalls until its own keep-alive gives up; a new connection is accepted by Docker's
port and then gets no answer (`Connection timed out during banner exchange`); after the restore the same local port
works again. Both are idempotent. A test that cuts restores in a `finally` or an `afterEach`; the container's removal
at the end of the run drops the rules too.

The mechanism was chosen by measurement. Cutting by `docker network disconnect` on a network of the run's own gave a
closed port (`Connection refused`) during the cut and a different published port after `docker network connect`, so it
was dropped. `docker pause` is no cut, since it freezes the server's processes as well.
`server/network-cut.test.ts` holds the rows that prove the capability.

## Cutting the route to the host

The network cut above never makes ssh's connect fail: Docker's published port on `127.0.0.1` accepts the TCP connect
for the container, so a cut host only ever times out in the banner exchange. The two reasons the specs ask for,
`ssh: connect to host … port …: No route to host` and `… Connection timed out`, need a connect that goes to the
host's own address.

The run has a Docker network of its own, `remote-oss-acceptance-<run id>` (`runNetworkOf`), labelled with the run.
`connectRunNetwork` of `tools/acceptance-run.ts` connects the host container to it, as well as to Docker's default
network, and gives its address there; the published port keeps working. The address is `HARNESS_ROUTED_ADDRESS` (and
`routedAddress` of the server fixture's host), and the run's ssh_config names it in the `routed` alias: the `harness`
account at that address, port 22, with no `ConnectTimeout`, so a connect that times out takes ssh's default. The
networks that a killed or cancelled run left are swept by the next run once they are older than two hours and hold no
container; a run's clean-up removes its own network, and a network that is left fails the run.

`cutRoute` and `restoreRoute` of `tools/acceptance-network.ts` (each takes a command runner, the container id and the
address) insert one
rule inside the container, scoped to that address, so Docker's published port is not touched:

| Cut | Rule | What `ssh routed` prints |
|---|---|---|
| `'unreachable'` | `iptables -I INPUT -d <address> -p tcp --dport 22 -j REJECT --reject-with icmp-host-unreachable` | `ssh: connect to host <address> port 22: No route to host` |
| `'silent'` | `iptables -I INPUT -d <address> -p tcp --dport 22 --syn -j DROP` | `ssh: connect to host <address> port 22: Connection timed out`, after the connect timeout |

proteus measured both in a room and on the CI runners ci-2, ci-6 and ci-7 (Docker 29, OpenSSH 10.2), and
`server/network-cut.test.ts` proves them in every run. Switching from one cut to the other leaves exactly one rule, and
both functions are idempotent. A test that cuts restores in a `finally` or an `afterEach`.

Which cut: the network cut above for a session that stalls once it is open (the connect works, the server never
answers, and a new connection times out in the banner exchange); a route cut for a connect that fails, which is what
F-2303 AC-17 (`No route to host`), F-2501 AC-18 and F-2601 AC-4 (`Connection timed out`) name.

## Host variants

The default host has the login shell BusyBox `sh` and BusyBox `wget`. One image carries every variant, and the variant
is chosen when the container starts, by an environment variable of `start-sshd`:

| Variable | Values | What `start-sshd` does |
|---|---|---|
| `HOST_FETCH` | `busybox-wget` (the default), `gnu-wget`, `curl`, `none` | removes the download tools the variant leaves out with `rm`, never `apk del` (which puts BusyBox's `wget` link back), and for `busybox-wget` links `/usr/bin/wget` to BusyBox |
| `HOST_SHELL` | `/bin/sh` (the default), `/bin/bash`, `/bin/zsh`, `/usr/bin/dash`, `/usr/bin/fish`, `/bin/tcsh`, `/bin/csh`, `/bin/mksh` | sets the login shell of the user `harness` with `usermod -s` |

`startHost({fetch, shell})` in `server/host-fixture.ts` starts a host with a variant of either kind. After `none` the host has neither `wget`
nor `curl` as the install script looks for them; `busybox wget` can still be called by that name.

`pnpm test:acceptance:variants` runs `server/fetch-tools.test.ts` once per download tool, each in its own mocha run on
its own host (`HARNESS_HOST_FETCH` picks the tool; unset, the file goes through all four). The rows serve the
stand-in archive from the host itself with BusyBox `nc`, so nothing leaves the machine; the client download of the
`none` variant reaches the same source through an `ssh -L` forward of the harness configuration. The rest of `server/`
runs once on the default host, in `pnpm test:acceptance:server`.

`pnpm test:acceptance:variants` also runs the login-shell files once per shell (`HARNESS_HOST_SHELL` picks the shell; unset,
all eight), each in its own mocha run on its own host: `server/login-shell-variant.test.ts` pins the shell the host
reports, `server/login-shells.test.ts`, `server/start.test.ts` and `server/shared-session.test.ts` prove that every
session hands its commands to POSIX `sh` whatever the login shell is, and `server/startup-runs.test.ts` counts how many
times each of the shell's startup files runs on a connect, in the default mode and with the platform known.

### The Ubuntu 26.04 host

A second image, `host-ubuntu/`, is `ubuntu:26.04`, pinned by its index digest. Its coreutils are uutils, not GNU's and
not BusyBox's, as on a user's Ubuntu 26.04 machine.
- **What it has:** OpenSSH's server with key login only, and two users. `harness` has login shell `/bin/sh`, which is
  dash, or one of the shells of `HOST_SHELL`. `harness-mute` (the alias `mute`) has the Alpine host's `mute-shell`,
  which the build takes from `host/` (the build context `alpine-host`). It also has GNU `wget` and `curl`
  (`HOST_FETCH`: `gnu-wget`, the default, `curl` or `none`), `iptables`, `xauth`, `procps`, the OpenBSD `nc`, `busybox`
  (not as `/bin/sh`) and `libstdc++6`.
- **`harness-bash`** has login shell `/bin/bash`. sshd starts it as a login shell that reads `~/.bash_profile` or
  `~/.profile` on a connect with no command, which the Alpine host's bash doesn't. So the `login-shells` suite runs in
  two parts: `login-shells-ubuntu` runs `timeouts.test.ts` and `profile-handoff.test.ts`, the rows about what a startup
  file does to the connect, on this host. `login-shells` runs the rest on Alpine's, with a row that pins its bash
  reading no startup file on the connect.
- **What it doesn't have:** the twelve other accounts of the Alpine host (`password`, `readonly`, `i686` and the rest),
  so rows that use them stay Alpine's. Nor does it have BusyBox's `wget`.
- **Its `start-sshd`** is its own: the Alpine one sets up the thirteen accounts and links BusyBox's `wget`.
- **The listening stand-in server** echoes through `nc` where `nc` is BusyBox's (Alpine), on loopback. Elsewhere it
  uses `busybox nc -ll`, because OpenBSD's `nc` runs no program per connection; that listener binds every address.
- **Rows that are Alpine's by their titles** (the probe's musl row, F-2401 AC-2's apk row) skip on another base
  (`hostBaseIs`, from `HARNESS_HOST_BASE`, which a launch with `hostBase` sets too). Each has an Ubuntu counterpart:
  `contracts V2: finds an Ubuntu 26.04 host to be a glibc Linux with uutils`, and `#1398: an Ubuntu 26.04 host (glibc,
  libstdc++6) connects with no prerequisite message`.

### The Ubuntu 18.04 and Debian 12 hosts

Two more images, for F-2401's prerequisite rows and F-3902 AC-1 (tooling-35), each pinned by its index digest:
- `host-ubuntu-18.04/` is `ubuntu:18.04`: glibc 2.27, below the server's, and OpenSSH 7.6, whose `sshd_config` has no
  `Include`, so its settings are appended to it (`ChallengeResponseAuthentication no` for keyboard-interactive);
- `host-debian-12/` is `debian:12`: glibc 2.36, above the server's, and OpenSSH 9.2, with its settings in
  `sshd_config.d/harness.conf`.

Both have the Ubuntu 26.04 host's two users (`harness`, login shell `/bin/sh`, and `harness-mute`, with the Alpine
host's `mute-shell` from the build context `alpine-host`), key login only, and the Ubuntu 26.04 host's `start-sshd`,
taken from `host-ubuntu/` (the build context `apt-host`), so neither copies a script. Each has GNU `wget` and `curl`,
of which `start-sshd` leaves the one `HOST_FETCH` asks for, plus `procps` and the OpenBSD `nc`. Measured: `ldd`
prints `GLIBC 2.27-3ubuntu1.6` and `GLIBC 2.36-9+deb12u14`. `sshd -T -C user=harness,host=x,addr=127.0.0.1` gives
password and keyboard-interactive login `no`, public key `yes`, root login `no`, and TCP and agent forwarding `yes`.

`HARNESS_HOST_BASE` (`alpine`, the default, `ubuntu-26.04`, `ubuntu-18.04` or `debian-12`) picks the image that
`startHost` starts the server rows' host from; another value fails the run. `pnpm test:acceptance:variants` runs the
shell-sensitive files, plus `server/install.test.ts` and `server/probe.test.ts`, once on the Ubuntu 26.04 host (`host
base ubuntu-26.04`). The two glibc hosts' rows are their own (F-2401's prerequisite rows, F-3902 AC-1), not that set.

The VSCodium run starts a host of another base beside its Alpine one for each base that a chosen launch names in
`hostBase`, one host per base. `remote-ubuntu`, the `remote` launch on Ubuntu 26.04, is one such launch. Each such host
gets:
- the run's key and password, and the download host's names;
- its own `ssh_config-<base>` beside the run's, which is the launch's `remote.SSH.configFile` and its
  `HARNESS_SSH_CONFIG`;
- its own container id, in `HARNESS_HOST_CONTAINERS` (JSON from base to id), which is the launch's
  `HARNESS_CONTAINER`;
- the launch's `hostSetup`, which runs there, not in the run's own host. A launch whose base the run didn't start
  fails its attempt (`<label>: the run started no host of base <base>`).

A glibc host is served the glibc server by the download host (tooling-68).

## Rows that fail in some runs

Each launch of a run starts with a line `acceptance: launch <label>`, so a run's log splits by launch.
`tools/flake-ledger.ts` reads the rows of the acceptance jobs from a run's job log, as `gh run view <id> --log` prints
it:

    node tools/flake-ledger.ts record <run id> <log file>   one run, into docs/qa/runs/<run id>.json
    node tools/flake-ledger.ts render                       docs/qa/flakes.md, from the recorded runs

A recorded run keeps its failed rows in full (title, launch, the first line of the failure) and a short key for each row
that passed. The folder keeps the newest 30 runs. The ledger lists each row that failed in a recorded run over its
latest 10 runs: those that failed and passed, and those that failed every time. A row that failed in two or more of
them is marked "(issue)". The recorded runs and the ledger are kept on the branch `qa/flakes`, updated after each
scheduled run, not on main.

## Download host

The VSCodium run starts a download host before the harness host, and stops it at the end of the run, also after a
failure (`tools/acceptance-downloads.ts`). The install rows fetch the server from it, or fail as the specs name. It is
one Node process with an HTTP and an HTTPS port, listening on `127.0.0.1` and on Docker's bridge gateway, and its
behaviour is chosen by the first segment of the path:

| Segment | Answer |
|---|---|
| `ok` | 200 with the server archive of the platform the path names (see below), `Content-Length` set; 404 for a platform the run has no archive for |
| `missing` | 404, empty |
| `missing-cors` | 404, empty, with an `Access-Control-Allow-Origin: *` header |
| `busy` | 503, empty |
| `junk` | 200 with 64 KiB of random bytes |
| `hang` | the request is accepted and never answered, until `GET /control/drop-hung` or the run's end |
| `cut` | 200 with the archive's length, then the connection drops after 1 MiB (the archive chosen as for `ok`) |
| `slow` | the archive, 64 KiB every 100 ms (the archive chosen as for `ok`) |
| `templates` | `/templates/devcontainer-index.json`: the run's template index once the run has written it (404 before); `/templates/broken-index.json`: an index cut off so it doesn't parse; `/templates/unreachable`: the connection dropped before any answer |
| `control` | `/control/devcontainer-control-manifest.json`: the run's control manifest once the run has written it (404 before); `/control/unreachable`: the connection dropped before any answer |

The archives are the VSCodium servers of the release the client is pinned to, for this machine's architecture: the
Alpine (musl) one and the glibc one. They're cached under `.vscode-test/downloads/` and checked against their sha256
(`SERVER_ARCHIVE`, by platform).
- A path segment `alpine-<arch>` (Remote - SSH's `${os}-${arch}` on a musl host), or the update service's
  `server-linux-alpine` (Alpine on x64) or `server-alpine-<arch>`, gets the Alpine server.
- `linux-<arch>` or `server-linux-<arch>` gets the glibc server, as for a Debian container (`GLIBC_IMAGE`, `debian:bookworm-slim` pinned by its index digest; the run pre-pulls no base image, so the daemon pulls it on the first row that uses it, as it does `OLD_GLIBC_IMAGE`).
- A path that names no platform, such as `/ok/x`, gets the Alpine server.
- A platform the run has no archive for, another architecture or another system, gets 404.
- Under `/machine/`, a `linux-<arch>` or `alpine-<arch>` of any architecture gets the run's archive of that system,
  for a host whose `uname` reports another machine than the one it runs on (tooling-35). Another system, or a path that
  names no platform, gets 404 there too.

The HTTPS certificate is the run's own, made in Node for `downloads` and `update.code.visualstudio.com` and kept in the run's folder; nothing trusts it. The
host's BusyBox `wget` verifies certificates through `ssl_client`, so an HTTPS download from it fails unless
`--no-check-certificate` is given (measured on the host's image).

The harness host reaches it by `--add-host downloads:<address>` and `--add-host
update.code.visualstudio.com:<address>`, and the editor reaches it on `127.0.0.1`. `clientReachOf` gives the address and
where the host listens, by the client's platform, and the host never listens on every interface:
- **Linux:** `host-gateway`, with the host also listening on Docker's bridge gateway.
- **macOS (colima):** the address lima gives `host.lima.internal`, looked up in a container; lima forwards it to the
  client's loopback, so the host listens on `127.0.0.1` only.
- **Windows (Docker in WSL2):** the distro's default gateway, the Windows side's WSL adapter, where the host also listens.

The launches get
`HARNESS_DOWNLOADS_HTTP`, `HARNESS_DOWNLOADS_HTTPS` and `HARNESS_DOWNLOADS_LICENSED` (the update service's name), the
bases as the harness host sees them, `HARNESS_DOWNLOADS_LOCAL`, the editor's base, and `HARNESS_DOWNLOADS_LOG`, the
request log, one line per request: time, method, path and user agent, and `HARNESS_DOWNLOADS_TLS_LOG`, the file
`<run>/downloads-tls.log` with one line per TLS handshake that names a server: time and server name. `startHost({downloads: true})` gives a host of
the server suite the same names, and `server/downloads.test.ts` holds the rows that prove the capability.

## Podman launch

`containers-podman` is the `containers` launch with `dev.containers.dockerPath` set to `podman` (the launch's `engine`
field), so only the extension's engine is Podman; the run's SSH host, registry and download host stay on Docker. It is
named only: a run makes it when `--launches containers-podman` names it. The machine needs Podman 5 or later, and the
run refuses without it (`acceptance: the containers-podman launch needs Podman 5 or later: <what podman printed>`).
Rootless Podman needs `newuidmap` and `newgidmap` setuid and `/etc/subuid` and `/etc/subgid` entries for the user.

The run copies its dev container image into Podman's storage (`docker save` into a file of the run's folder, then
`podman load`) and gives the tests `HARNESS_ENGINE=podman` and `HARNESS_ENGINE_IMAGE`, the name Podman lists that image
under (`docker.io/library/…`). The suite's rows spawn the engine through `engineCli()` of `windows/harness.ts`, never a
literal `docker`. At its end the run removes its Podman containers (by the run's label), the loaded image and a `vscode`
volume made after the run began; `pnpm acceptance:clean` removes the containers and the image of a run on a machine
with a working Podman, and leaves the volume.

## Kubernetes launch

`containers-k8s` is the `containers` launch with a Kubernetes cluster of the run's own (`kubernetes: true`), for the
rows of a pod window (F-0501). Before the launches, a run that makes it starts a kind cluster in the run's Docker
(`tools/acceptance-kubernetes.ts`): kind and kubectl at pinned versions, downloaded into
`.vscode-test/downloads/kubernetes/` and checked against their sha256, the node image by digest, and the cluster named
`remote-oss-` and 12 hexadecimal digits of the run id's sha256. The run loads its dev container image into the node and
applies the pod of `K8S_POD` (`tools/acceptance-launches.ts`): the pod `pod-window` in the namespace `acceptance`,
which the kubeconfig's context has as its current one, whose one container `main` runs the dev container image doing
nothing. The launch's editor has `KUBECONFIG` set to `<run>/kubernetes/kubeconfig` and `<run>/kubernetes/bin`, which
holds the pinned `kubectl`, first on its `PATH`. kind and kubectl are pinned for Linux on x64 and arm64, and a run on
another machine refuses the launch. The run deletes the cluster at its end; kind labels the cluster's node containers
with the cluster's name, not the run's label, so `pnpm acceptance:clean` removes the run's nodes by that name, and the
opening sweep removes another run's nodes older than two hours.

## Pinned extensions of other publishers

A plain launch's `pinnedExtensions` names extensions of other publishers by their ids in `PINNED_EXTENSIONS`
(`tools/acceptance-pinned-extensions.ts`). Each is pinned to one release on Open VSX: its version and the sha256 of its
VSIX file. A run that makes such a launch fetches the file into `.vscode-test/downloads/extensions/` and checks it
before anything else. A cached file whose sha256 matches is kept, and any other is downloaded again; a download that
doesn't match stops the run. The run installs the file into the launch's own extensions folder, with the gallery
unreachable, as it installs its own VSIX files. Right after the launch's `acceptance: launch <label>` line, the log names
each pinned extension's id, version and sha256. CI caches the folder under a digest of the pins (`ci.yml`). A new
release is a change of the pin, with a run of its own.

`containers-tools` is the `containers` launch with Container Tools (`ms-azuretools.vscode-containers` 2.4.5, MIT;
#3826), for the rows of F-0603. It is a launch of its own because the extension's activity-bar entry and views would
change what the other containers launches observe. Its settings turn the editor's telemetry off, because the extension
carries a telemetry client.

The rows of F-0603 that need the one-time attach warning not yet accepted (#5469) each run in a launch of their own, since
the warning stays accepted for the rest of a launch's profile: `tools-selection`, `tools-removed`,
`tools-stopped` and `tools-restricted` run one file each of `containers-tools-fresh`, and
`tools-restricted` has workspace trust on. `containers-tools-ui` runs Container Tools on the UI side
(`remote.extensionKind`) for the row of a window attached to a container.

## Genuine VS Code launch

The `genuine` launch starts VS Code at the recorded version of ADR-0007 as amended (`EDITOR_VERSION`, 1.139.1, downloaded under `.vscode-test/` on
first use) instead of the run's VSCodium, with the extensions installed in a folder of its own, `<run>/extensions-genuine`,
by VS Code's CLI. Two launch fields do it: `client: 'vscode'` names the editor, and `namedOnly: true` keeps the launch
out of a run that names no launches, so only `--launches genuine` makes it (it comes after every VSCodium launch, and only `ssh-no-proposals` and `genuine-floor` come after it). The launch
sets `REMOTE_OSS_ACCEPTANCE_SCRIPT` to the empty string, so the extension shows its real dialogs, which the rows read and
answer in the window (`waitForDialog`, `dialogKindOf`, `answerDialog`, `settingsEditorOf`); `localServerDownload` is off,
so a failed download on the host never falls back to a download on the runner. `HARNESS_EDITOR_EXECUTABLE` is the
executable the launch started, and `editorProduct()` reads the `product.json` beside it.

Nothing reaches Microsoft or GitHub from the rows, other than a launch with `publisherDownloads` (below), in two ways. The host's side is shown by the download host: it
answers for `update.code.visualstudio.com`, its request log shows what the host asked for, and its TLS log shows which
names. The client's own traffic (telemetry, the update check, the gallery, experiments, settings search and the
built-in chat) is not seen there, so the launch turns each off in its settings: `telemetry.telemetryLevel`,
`update.mode`, `extensions.autoCheckUpdates`, `extensions.autoUpdate`, `workbench.enableExperiments`,
`workbench.settings.enableNaturalLanguageSearch` and `chat.disableAIFeatures`. Every editor the run starts, this one and VSCodium alike, also gets `--disable-crash-reporter`. That wins over the `enable-crash-reporter` VS Code's first run writes into `~/.vscode/argv.json`, so no crash report goes to its publisher, and the user's file stays as it is. The row for an MIT release address (F-3902 AC-15) needs `github.com`
to reach the download host: as root on the harness host it adds `<gateway> github.com` to `/etc/hosts` (rewritten in
place, as the file is a bind mount) and a DNAT rule from port 443 of the gateway to the download host's HTTPS port, and
removes both in its `finally`. The container's removal at the end of the run is the backstop. If the `finally` failed, a launch after it in the same run (`ssh-no-proposals`) would run with `github.com` routed to the download host; its rows download nothing, so that changes nothing for them.

A row whose SSH host is the machine of the run (`runnerSshHost()`, F-0417 AC-29) starts the pinned OpenSSH server as the run's own user on the loopback, and, because the CLI-source editor's template names the download host as `downloads`, a name only the engine's containers resolve through `--add-host`, appends `127.0.0.1 downloads` to the runner's `/etc/hosts` with `sudo -n` (in place, once, as the file may be a bind mount) and takes the line out again when the host stops, or when starting it fails; each change writes a line to the run's output. `downloads` is the name of the download host's certificate, and the host also listens on the loopback. A runner without passwordless `sudo` fails the row's `before` with sudo's own message.

The `genuine-licensed` launch is the one with `publisherDownloads`: it connects Remote - SSH to the run's host in a profile of its own, answers the licence question with Accept and Continue, and checks the server of the client's commit, the remote indicator, a terminal on the host and that a reload asks nothing (`tests/acceptance/genuine-licensed/`). Its template names the update service's Alpine server, as the run's SSH host is Alpine.

A launch with `publisherDownloads: true` takes its server from Microsoft's update service, the server of the genuine
client's own commit, and its rows accept the licence in the product's own modal, as the user decided on 2026-11-01
(D-104), on any machine and in any CI job since 2026-11-02 (D-106). While it runs, the harness host resolves `update.code.visualstudio.com` through DNS:
before the launch the run moves the host's line for that name out of `/etc/hosts` into `/etc/hosts.update-service`
(rewriting the file in place, as it is a bind mount), and before the next launch without the field it puts the line
back. The log says each change (`acceptance: the harness host resolves update.code.visualstudio.com through DNS`, then
`… to the download host`). The client's download, as Dev Containers makes it, needs nothing from the run: the runner
resolves the name itself.

These launches run wherever a launch runs genuine VS Code: the user's acceptance of the licence covers any machine and
any CI job (D-106, which widened D-104's genuine CI job). The field also marks every launch whose rows click "Accept
and Continue", whether or not its server comes from the publisher, so all of them pass the same gate: the run refuses
such a launch unless `HARNESS_GENUINE_VERSION` names the genuine version it runs (`acceptance: <label>: a launch that
takes the server from the editor's publisher or accepts its licence names the genuine version it runs (D-106): set
HARNESS_GENUINE_VERSION`). Anyone can set the variable, so the gate guards against an accident, not against intent. The tools rows check the
rest: every launch whose suite answers a dialog with "Accept and Continue" has the field, only such a launch names
`update.code.visualstudio.com` or `vscode.download.prss.microsoft.com`, only a genuine launch on the harness host has
the field, every genuine launch keeps `telemetry.telemetryLevel` off and `update.mode` none, no part of the VSCodium
job makes a genuine launch, and the genuine job's lists make only genuine launches.

    node tools/acceptance.ts --editor vscodium --launches genuine

`ssh-no-proposals` is the same client and settings with the proposed API not enabled (`proposedApi: false`), for F-2001
§3.4's setup notice in the editor the family's users start from. It also comes last and only when named, after
`genuine`. The family's gate tells a profile once, and a "Not Now" keeps it silent until a probe passes; the launch has
a profile of its own, so the "Not Now" of the VSCodium `no-proposals` launch's rows never reaches it:

    node tools/acceptance.ts --editor vscodium --launches genuine,ssh-no-proposals

`genuine-containers` is the same client with Dev Containers (ours; the other extension of that name is never installed) and Docker, and the editor's server address set to the run's stand-in licensed host (`${HARNESS_DOWNLOADS_LICENSED}`), so the first Reopen in Container asks the licence question of a server under terms of its own, for F-1402. Nothing reaches the editor's publisher and no row accepts a licence. It builds the run's dev container image like the containers launches. It comes last of the genuine launches and only when named, at either version:

    node tools/acceptance.ts --editor vscodium --launches genuine-containers

`genuine-accept-a` and `genuine-accept-b` are `genuine-containers` with the editor's publisher as the server's address (`https://update.code.visualstudio.com`), the only launches whose rows accept the server's licence and download the server from the publisher, which D-106 allows wherever they run. Each launch has a profile of its own and the two share the run's `vscode` volume, so they run in this order: profile A accepts and installs the server of the client's commit into the volume and is asked nothing after a reload, for another container or after the editor restarts; profile B asks again, leaves no server process when it cancels, and when it accepts connects with the server already in the volume. Profile B's rows fail with what to run first when the volume holds no server of the client:

    node tools/acceptance.ts --editor vscodium --launches genuine-accept-a,genuine-accept-b

The genuine launches run the recorded version unless the job names the floor: the variable `HARNESS_GENUINE_VERSION` is
`1.139.1` (the default when it is unset) or `1.125.0`, and any other value fails the run before it starts. The run
downloads that version, installs the family's extensions into it, and gives the tests the version as
`HARNESS_EDITOR_VERSION`. `ssh-no-proposals` runs at the recorded version only: at the floor the editor lets Remote - SSH resolve without the proposals, so a run that names the floor and that launch fails before it starts. The `genuine` launch also installs Remote Explorer, so its suite shows the Remotes view's SSH
group at either version with no connect (a genuine editor cannot connect to the run's host: its install of the run's
VSCodium server archive ends in `UnpackFailed`, so the existing rows stop at the declined licence). CI runs both versions:

    HARNESS_GENUINE_VERSION=1.125.0 node tools/acceptance.ts --editor vscodium --launches genuine

## The host's other accounts (D-85)

Besides `harness`, the host image has fifteen users, and the run's `ssh_config` has an alias for each use of them. The
`Match User` blocks that give them their rules are at the end of `/etc/ssh/sshd_config`: Alpine includes
`sshd_config.d/` at the top of the file, where a `Match` would swallow every line after it.

| Alias | User | What it is for |
|---|---|---|
| `password` | `harness-pw` | login by password only (no public key); the password is the run's own, 24 letters and digits |
| `twofactor` | `harness-2fa` | the Ubuntu 26.04 host only: keyboard-interactive through PAM, the run's password and then a one-time code of the run's secret (`HARNESS_TOTP_FILE`; RFC 6238, six digits, a window of three steps) |
| `expired` | `harness-expired` | the Ubuntu 26.04 host only: keyboard-interactive through PAM, the run's password, marked expired, so the login asks for the current password and a new one twice |
| `ask-odd` | `harness-odd` | the Ubuntu 26.04 host only: keyboard-interactive through PAM, first `Favourite colour? ` with the answer shown, a question the extension doesn't recognise (any answer goes on), then `Password: `, the run's password; left unanswered, sshd drops the login at its `LoginGraceTime`, 120 s, a global setting |
| `password-retry` | `harness-pwonly` | login by password only, with three password prompts: sshd offers no keyboard-interactive to this user, so a refusal reads `Permission denied (password).`; the password is the run's own, as `password`'s |
| `password-ask` | `harness-pw` | `password`, but its host key is asked against its own `known_hosts_password_ask`, which a test deletes to make the key unknown again |
| `x11-forbidden` | `harness-nox11` | the run's key; sshd refuses X11 forwarding (`X11Forwarding no`), and the entry asks for it with `ForwardX11 yes` |
| `agentfwd-tmpdir` | `harness-tmpdir` | the run's key, forwarding the run's agent as `agentfwd` does; the login shell (`tmpdir-shell`) sets `TMPDIR` to `~/tmp`, a folder of the account's own, then is `sh`, for a command, a script on standard input and a login terminal alike |
| `agentfwd-notmp` | `harness-notmp` | the Ubuntu 26.04 host only: the run's key, forwarding the run's agent; an ACL entry on `/tmp` (`u:harness-notmp:r-x`) lets the account create nothing there, while OpenSSH 10.2 keeps the forwarded socket under `~/.ssh/agent`, so the agent still works; a row lifts it as root with `setfacl -x u:harness-notmp /tmp` and puts it back with `setfacl -m u:harness-notmp:r-x /tmp` |
| `noforward` | `harness-nofwd` | the run's key; sshd refuses TCP forwarding (`AllowTcpForwarding no`) |
| `nosocket` | `harness-nosock` | the run's key; sshd refuses stream-local forwarding (`AllowStreamLocalForwarding no`), which socket mode's tunnel needs |
| `noall` | `harness-noall` | the run's key; sshd refuses all forwarding (`DisableForwarding yes`) |
| `noforward-key` | `harness` | a key of its own (`id_noportfwd`), given to the key accounts with `no-port-forwarding` on its `authorized_keys` line: sshd allows forwarding, and the key's sessions get none |
| `x11-timeout`, `x11-noauth` | `harness` | `ForwardX11 yes` untrusted with `ForwardX11Timeout 60s`, or with an `XAuthLocation` that names no program, both refusing the trusted request (F-2312) |
| `x11-untrusted`, `x11-match` | `harness` | the run's key with `ForwardX11 yes` and `ForwardX11Trusted no` (Debian's OpenSSH makes `ForwardX11 yes` alone trusted), or `ForwardX11 yes` and `ForwardX11Trusted yes` given only in a `Match originalhost` block (F-2312) |
| `pty-force`, `pty-yes`, `pty-no` | `harness` | the run's key with `RequestTTY force`, `yes` or `no` in the entry (F-2106) |
| `changedkey` | `harness` | the run's key against its own `known_hosts_changedkey`, which pins another key under `HostKeyAlias changedkey`, with `StrictHostKeyChecking no`: ssh finds the host key changed, connects, and disables password and keyboard-interactive login and every forward ("Port forwarding is disabled to avoid man-in-the-middle attacks.") |
| `fwd-busy`, `fwd-busy-exit`, `fwd-static`, `fwd-gateway`, `fwd-remote`, `fwd-dynamic`, `fwd-open`, `fwd-noopen`, `fwd-clearall`, `fwd-exit`, `fwd-dynamic-exit` | `harness` | the run's key; each adds forwards to the client's configuration: `LocalForward 13020 127.0.0.1:8660` (`fwd-busy`, and `fwd-busy-exit` with `ExitOnForwardFailure yes`), `LocalForward 13010 127.0.0.1:8657` (`fwd-static`), `GatewayPorts yes` with `LocalForward 13001 127.0.0.1:8661` (`fwd-gateway`), `RemoteForward 19000 127.0.0.1:19101` (`fwd-remote`), `DynamicForward 11080` (`fwd-dynamic`) and a dynamic `RemoteForward` with `PermitRemoteOpen any` (`fwd-open`, port 19201) or `none` (`fwd-noopen`, port 19200), `ClearAllForwardings yes` (`fwd-clearall`), `ExitOnForwardFailure yes` alone (`fwd-exit`) and `DynamicForward 13030` with `ExitOnForwardFailure yes` (`fwd-dynamic-exit`) |
| `fwd-bind-wait`, `fwd-bind-host` | `harness` | the run's key and nothing else, under names no other row opens, so the editor holds no label of them when a row reads a first connect's (F-2502 BR-2) |
| `i686` | `harness-i686` | the run's key; its `~/.profile` puts a folder first on `PATH` whose `uname -m` prints `i686` (the connect's shell is a login shell) |
| `readonly` | `harness-ro` | the run's key; its `.vscodium-server-insiders` and `bin` folders exist, are owned by root and cannot be written by the user |
| `mute` | `harness-mute` | the run's key; the login shell `/usr/local/bin/mute-shell` runs a command given with `-c` and otherwise never answers |
| `harness-fish` | `harness-fish` | the run's key; its login shell is `/usr/bin/fish` |
| `harness-bash` | `harness-bash` | the run's key; its login shell is `/bin/bash`, on the Alpine host and the Ubuntu 26.04 host |
| `harness-zsh` | `harness-zsh` | the run's key; its login shell is `/bin/zsh` |
| `harness-dash` | `harness-dash` | the run's key; its login shell is `/usr/local/bin/sh`, a link to dash |
| `harness-ksh` | `harness-ksh` | the run's key; its login shell is `/bin/ksh` |
| `harness-csh` | `harness-csh` | the run's key; its login shell is `/bin/csh` |
| `harness-tcsh` | `harness-tcsh` | the run's key; its login shell is `/bin/tcsh` |
| `master` | `harness-pw` | `password`, behind `ControlMaster auto` (socket `cm-%C` in the run's folder, `ControlPersist 600`) |
| `master-ask` | `harness-pw` | `password`, behind `ControlMaster ask` (socket `cm-ask-%C`) |
| `master-yes` | `harness-pw` | `password`, behind `ControlMaster yes` (socket `cm-yes-%C`) |
| `master-autoask` | `harness-pw` | `password`, behind `ControlMaster autoask` (socket `cm-autoask-%C`) |

The run's password is written to `<run folder>/host.env` (`HOST_PASSWORD=…`, mode 600), which `docker run` reads with
`--env-file`, so it never appears in a command line, and to `<run folder>/password` (the bare password, mode 600), whose
path is the harness variable `HARNESS_PASSWORD_FILE`. A test gives it to ssh through an `SSH_ASKPASS` script that prints
it (with `SSH_ASKPASS_REQUIRE=force`), or puts it in a script entry `{surface: 'maskedInput', match, answer: {text}}`,
and the record keeps `<supplied>`. Nothing prints it. `docker inspect` does show `HOST_PASSWORD` in the container's configuration (the env file becomes the container's environment); that is acceptable only because the password is a per-run fake that opens nothing but the run's own throw-away host (R-26). A `ControlPath` is `<run folder>/cm-%C`, about 75 characters on a
Linux runner, under the 108 of a socket path.

The VSCodium run also makes further keys in its folder (`tools/acceptance-keys.ts`), and the host takes them:

| File | What |
|---|---|
| `id_passphrase` | ed25519, comment `acceptance-passphrase`, protected by the run's passphrase. The passphrase is in `<run folder>/passphrase` (mode 600, the harness variable `HARNESS_PASSPHRASE_FILE`), and `<run folder>/askpass-passphrase` prints it for `SSH_ASKPASS`; `ssh-keygen` gets it the same way, so no command line holds it |
| `id_passphrase_stranger` | ed25519, comment `acceptance-stranger`, protected by the same passphrase; the host doesn't accept it |
| `id_second` | ed25519 without a passphrase |
| `id_loose` | a copy of `id_second` with mode 0644, which ssh refuses to use |
| `ca`, `id_certified`, `id_certified-cert.pub` | the run's own authority, and a key it signed for the principal `harness-cert` |
| `id_noportfwd` | ed25519 without a passphrase, comment `acceptance-no-port-forwarding` |
| `changed_host_key`, `known_hosts_changedkey` | a throwaway key the host never has, and the known-hosts file of `changedkey` that pins it |

The host accepts `id_passphrase` and `id_second` for its key accounts (`AUTHORIZED_KEYS_FURTHER`), `id_noportfwd` for them
with `no-port-forwarding` before it on its line, and the user
`harness-cert` accepts only a certificate of the run's authority (`TrustedUserCAKeys`, from `CA_PUBLIC_KEY`). Their
aliases leave the agent to the environment and set no `BatchMode`, so ssh may ask for a passphrase:

| Alias | User | Keys |
|---|---|---|
| `passkey` | `harness` | `id_passphrase` |
| `passkey-then-second` | `harness` | `id_passphrase`, then `id_second` |
| `loosekey` | `harness` | `id_loose` |
| `certonly` | `harness-cert` | `id_certified` and its certificate |
| `certonly-nocert` | `harness-cert` | `id_second`, without a certificate |

The run starts its own `ssh-agent` on `<run folder>/agent.sock` (or in a short folder under `/tmp` when that path
would pass a Unix socket's limit) before the editor and ends it with the run. Every
launch gets `SSH_AUTH_SOCK` and `HARNESS_AGENT_SOCKET` naming it. `HARNESS_OTHER_AGENT_SOCKET` names a socket in the same folder that no agent serves until a row starts one there. It starts empty, and it can't ask the user anything
(no askpass, no display), so a key added with confirmation can't be used.

`server/host-accounts.test.ts` shows each account does what it is for.

## A Git repository over SSH

`gitSshServer()` (`windows/git-ssh-server.ts`, card #4665) starts a Git-over-SSH repository server on the run's own
engine, on its default network, which dev containers and the bootstrap container of a clone in a volume also use. A
row reaches it at `urlFor(name)` (`ssh://git@<address>:22/srv/git/<name>.git`) or `scpUrlFor(name)`, after
`repository(name, files)` has made the repository with one commit on `main`. The server's one account, `git`, accepts
only `clientKeyFile`. A row that wants a clone to get through runs it inside `withClientKey(server, body)`, which adds
that key to the run's agent and removes it after, so the agent stays empty for the other rows; `gitSshServer({passphrase: true})` makes that key with the run's passphrase, which `withClientKey` gives the agent through the run's askpass script. Host keys
are checked strictly with `knownHostsLine`, and no row turns that off. A compose dev container is on its project's
network, which Docker keeps apart from the default one, so it doesn't reach the server.
`containers-git/git-ssh-server.test.ts` shows the three outcomes: listed with the key, `Permission denied (publickey)`
without it, and the host key refused when it isn't known.

## Relaunching the editor

A row of a plain launch can restart the launch's editor with a changed environment: `relaunch(name, {environment})` in `windows/harness.ts`. The row writes a request to `request.json` in the folder `REMOTE_OSS_ACCEPTANCE_RELAUNCH` names (`<run>/<label>/relaunch/`); the harness, which started the editor, stops it (after the grace its group is killed), starts it again with the launch's own arguments and the environment merged with the request's, waits for the launch's own window to activate, and answers in `response.json`. The row then opens window `name` again from that window, on the folder or workspace file it showed, and waits for its agent to activate. A launch of the runner has no such variable, so `relaunch` fails there with `relaunch is for plain launches`. `environmentOf(name, variable)` reads a variable from a window's extension host.

## A remote Windows or macOS target

`node tools/remote-target.ts --target <name> --commit <sha> --launches <entry>[,<entry>...]` runs the VSCodium launches
at a commit of the public repository on a Windows or macOS machine over SSH, in the desktop session of its account, and
copies the run's logs back. **These runs are for iterating only: the evidence for a merge stays the hosted Actions runs.**

The targets file is `REMOTE_TARGET_FILE`, else `~/.config/remote-target/targets.json`. It never lives in the
repository, and nothing in the repository names a target's address or keys:

```json
{
  "targets": {
    "<name>": {
      "system": "windows",
      "host": "<address>",
      "user": "<account>",
      "hostKey": "ssh-ed25519 <base64>",
      "identity": "<private key file>",
      "bundle": "C:\\<folder>",
      "imageVersionFile": "C:\\<file>",
      "minutes": 90
    }
  }
}
```

`system` is `windows` (the default) or `macos`; a macOS target has no `bundle`, and its `imageVersionFile` is an
absolute path. A macOS target may name `engineImageSums`, the absolute path of its image's `SHA256SUMS` file, whose line
for colima's cache pins the engine's disk image. The bundle folder is on the Windows target's image: `SHA256SUMS`, `ubuntu-24.04.rootfs.tar.gz`, `debs\` with Docker's engine
and its dependencies, and `win\` with `docker.exe`, `docker-compose.exe` and the buildx release platform.yml pins.

**Before any SSH,** the command refuses:
- an environment with `GH_TOKEN`, `GITHUB_TOKEN` or any `*_TOKEN`;
- a launch with a field a target does not set up yet: `needsDevContainerImage`, `runner-remote`, `wslDistros`,
  `windowsHost`, `windowsClient`, `sshClient`, `engine` or `registry`;
- a commit that is neither a tip on the public repository nor an ancestor of its main branch.

**SSH** runs with a config file of the run's own: the target's pinned host key alone, batch mode, its key only, no agent,
no forwarding and no environment sent. A changed host key is refused, and so is an account with no desktop: on Windows
one with no Active console session (`query user`), on macOS one that does not own the console (`/dev/console` is
root's at the login window).

**On a Windows target** (`tools/remote-target/windows.ps1`):
- **One run at a time:** `%USERPROFILE%\remote-target\run.lock` names the holding run's commit and start. A run whose
  holder is gone is a crashed one, and the next run ends its process tree, scheduled task and distro first. A run also
  removes every other run's leftover task, distro and copy of the script before it starts.
- **The bundle's files** are checked against `SHA256SUMS`, and buildx against platform.yml's pin.
- **The commit** is fetched into the account's clone with no credentials, and checked out detached. A file whose
  working copy has CRLF where the repository has LF is checked out again, since a CRLF entrypoint ends the host
  container at once; the run is refused if one remains.
- **The launches run in the account's desktop session:**
  - They run in a scheduled task of the run's own, made from an XML and read back: the account's interactive token with
    no stored password, no power condition, the run's minutes as its limit, and one instance.
  - The task imports a fresh WSL distro from the bundle, and installs its packages from the bundle's files with no apt
    source.
  - It starts the distro's engine on its private address (NAT mode only), and puts `tools/engine-stand-in.ts` in front
    of it, as platform.yml does.
  - It installs the repository's pnpm into the run's folder, prints the fidelity block, and runs
    `pnpm test:acceptance:vscodium`.
  - It keeps the logs of each container the run starts: a reader follows them from the engine's start event, since the
    harness removes its containers with their logs, and the die event records the container's exit code.
- **The run's end:** the task writes its exit code to a file, the run's SSH session streams its console until that file
  appears, and the task and the distro are removed when the run ends, cancelled or not. Cancel and timeout end the
  task's whole process tree, from the pid it writes. A cancel first ends the run's own phase on the target, from the pid
  and start time in `run.lock`, so that a cancel during the fetch or the bundle check leaves no task behind.

**On a macOS target** (`tools/remote-target/macos.sh`, for the system's own bash 3.2):
- **One run at a time,** with `~/remote-target/run.lock` as on Windows. A crashed run's job, LaunchAgent and engine are
  ended before the next run starts, and so is every other run's leftover LaunchAgent and copy of the script.
- **The commit** is fetched into `~/remote-target/remote` with no credentials, checked out detached and cleaned.
- **The launches run in the account's desktop session:**
  - They run in a LaunchAgent of the run's own, written into the run's folder (never `~/Library/LaunchAgents`, which
    loads again at login), bootstrapped into the account's `gui/<uid>` domain and read back: the Aqua session, started
    at load and never again, no stored credential.
  - With `engineImageSums`, the engine's disk image is checked against its pin twice, by the command before it copies
    anything and by the job before colima starts, and the run is refused on a mismatch. After the start, the run is
    refused if colima took any other disk image.
  - The job starts colima's default engine afresh with the hosted macOS job's mounts (the home folder and `/tmp/colima`,
    writable), and refuses the run when the engine does not see a file written under `/tmp/colima`, the harness's run
    base.
  - It installs the repository's pnpm into the run's folder, prints the fidelity block (with the engine's disk image's
    digest, and its pin or `unpinned (downloaded)`), and runs `pnpm test:acceptance:vscodium` with
    `HARNESS_RUN_BASE=/tmp/colima`.
  - It keeps the logs of each container the run starts, as on Windows.
- **The run's end:** the job writes its exit code to a file, the run's SSH session streams its console until that file
  appears, and the LaunchAgent and the engine are removed when the run ends, cancelled or not. So is any job the editor
  submitted to launchd from the clone, such as its updater's ShipIt, which launchd would start again after a kill, with
  the update it would install. Cancel and timeout end the job's process tree from the pid and start time it writes, then
  the editor, node, docker and git processes of the account that started after the run did and that launchd adopted;
  the login session's own processes are older. A cancel first ends the run's own phase, as on Windows.

**The logs** come back into `<runs>/<target>/<sha8>-<UTC time>/` (`REMOTE_TARGET_RUNS`, else `~/remote-target/runs`):
`remote-target.log`, and `target/` with the run's `console.log`, `engine.log`, `engine-stand-in.log` and `task.xml`
on Windows or `job.plist` on macOS, and `containers/` with each container's output and error logs (`died.txt` names each container that ended, with its exit
code, and `watch.log` each one started).

**Exit codes:** 0 when the launches passed, else one of these. The target never passes on the launches' own code, a
count of failures, since it could read as one of the others.

| Code | When |
| --- | --- |
| 1 | the launches failed, or the target's task or job failed before they ended |
| 2 | refused before SSH, or for the host key or the session |
| 65 | the target refused: its environment, its bundle, its clone, its task or job, its engine's disk image or its mounts |
| 75 | another run holds `run.lock` |
| 124 | the run passed its minutes |
| 125 | the SSH session was lost |
| 126 | the task or the job ended with no exit file |
| 130 | cancelled here |
