# Brief: personalization and relays (C16)

Owner: athena (architect). Plan: #1807 group 15, part 2. Specs:
- remote-oss/remote-containers#54 (F-1001 Git configuration copy);
- #77 (F-1002 Git credential forwarding);
- #79 (F-1003 SSH agent forwarding);
- #101 (F-1004 GPG agent forwarding);
- #109 (F-1005 Docker credential helper);
- #116 (F-1006 GitHub CLI authentication);
- #102 (F-1007 Dotfiles);
- #105 (F-1008 Display server forwarding).

F-1008 is `spec:draft` and unseeded. The rest are `spec:reviewed`.

Decisions: D-105, R-26, R-27, R-79, ADR-0009, ADR-0010, ADR-0013, `contracts.md` §1 and §2, `brief-attach.md` §4,
`brief-volumes.md` §3. A host reached over SSH (F-1003 6.5, F-1002 BR-14) is group 16's.

## 1. The connect order (C7 and C10; amends `contracts.md` §2)

**The order changes.** The relays need a program of ours in the container, and the only runtime every container has
once we've touched it is the VS Code server's own `node` (the one C11's dialer already uses). The reference already has
the server installed while the blocking hooks run: they run under "Starting server" (F-0415 5.0 step 6), and F-1003's
relay exists "right after the requirements check … before any lifecycle command" (F-1003 5.0 step 3). So:

1. **The container:**
   - **Dev containers:** C7 runs `up --skip-post-create`, which finds or creates the container and runs no lifecycle
     command. Wayland's `--mount` is decided here (§3.5).
   - **Attach:** C12 runs `set-up --skip-post-create`, which does the patches only.
   - **Pinned against the bundled CLI:**
     - `--skip-post-create` skips `onCreateCommand` and `updateContentCommand` too, not only the post-create set;
     - `initializeCommand` still runs on the host in `up`, before creation.
2. **The server files:** lib-server's probe (the requirements check, S346), plan and transfer, under "Installing
   server" (S209).
3. **Phase E**, the early personalization of §3: the relay host and the relays (F-1003, F-1004, F-1008's X11), the
   system-level Git credential step (F-1002), the Docker credential helper (F-1005) and the `known_hosts` copy.
4. **The blocking hooks:** `run-user-commands --container-id <id> --skip-non-blocking-commands` under "Starting server"
   (S334), with `--remote-env NAME=value` for each relay variable.
   - **Precedence:** the CLI builds the user-command environment as probe, then `--remote-env`, then the
     configuration's `remoteEnv`. That gives F-1003 BR-13's `containerEnv` < relay < `remoteEnv` with no work of ours.
   - **Values:** they're socket paths, not secrets.
   - **Attach:** the run takes `--config <attach file>` as in `brief-attach.md`.
   - **Failures and progress:** C8's classification (F-0410's dialogs, containers-149's S420) now applies to this run's
     outcome, unchanged, where it applied to `up`'s. The lifecycle presenter (the "Configuring..." terminal, S085)
     takes this run's JSON log stream.
5. **The server starts.** The relay variables join `Connected.extensionHostEnv`, between the probed environment and
   `remoteEnv` (`extensionHostEnvironmentOf` gains the middle argument). So the remote extension host, its terminals
   and its tasks inherit them (F-1002 §16), and lib-server's start needs no new input.
6. **Background run 1:** `run-user-commands … --stop-for-personalization`, with the dotfiles options (F-1007). The CLI
   runs `postCreateCommand`, then dotfiles, then stops (its order, measured in the bundled CLI).
7. **Phase P**, the personalization of §4: the Git configuration copy (F-1001), the global Git credential step (F-1002),
   and the `gh` login (F-1006, not awaited).
8. **Background run 2:** `run-user-commands` with no stop, with the dotfiles options again (§4.1). The markers skip
   what ran, so `postStartCommand` and `postAttachCommand` run (F-0415 5.0 steps 8 and 9, AC-32).

**Amendments:**
- `brief-attach.md` §4 steps 3 and 11 take this order: `set-up --skip-post-create`, then the Alpine step, the server
  files, phase E, the blocking run, the start, and the two background runs.
- `contracts.md` §2 steps 3 to 6 are rewritten to the eight steps above.
- C3 gains `--skip-post-create`, `--stop-for-personalization`, the dotfiles options and `--remote-env` on its builders.

## 2. The relay host (C16, one per connection)

- **The container side:** `relay-host.js`, shipped as text and written beside the server by the install step, as
  C11's relay script is. It's owned by the remote user, mode 0644.
  - **How it runs:** one long-lived `docker exec -i --user <remote user> <id> <server node> relay-host.js` through
    C2. It runs until the connection's lease ends.
  - **What it listens on:** the Unix sockets C16 tells it to, each created mode 0600, owned by the remote user, at a
    fresh path per connection.
  - **What it does with a connection:** it opens a numbered stream over its stdio and pipes both ways.
  - **The framing** is ours (R-27): `open <stream> <kind>`, `data <stream> <length>`, `close <stream>`, in binary
    frames. Unit rows cover the codec.
  - **Frames from the container are untrusted input** (dike on #2044). The host side enforces:
    - a payload of at most 64 KiB per frame;
    - at most 64 open streams per relay host;
    - only the kinds C16 set up for this connection.

    A frame over the cap, an unknown frame type or kind, or a malformed header ends the relay host (every stream
    closed, one log line). A stream opened beyond the cap is closed at once, with one log line. Writes honour Node's
    stream backpressure in both directions, so a slow host socket pauses the exec's stdout, not memory. There's a unit
    row per cap and per malformed case.
- **The host side:** C16 demultiplexes each stream by kind:
  - `ssh-agent` connects to the host agent: the UI process's `SSH_AUTH_SOCK`, or on Windows the agent pipe of ADR-0013;
  - `gpg` connects to the GnuPG host's `agent-extra-socket` (§3a): locally with the Gpg4win/Cygwin socket handshake
    from the dev container CLI's socket primitive (MIT; F-1004 §16), on an SSH host through `fs_connect`, in a distro
    through `relay-connect.js`;
  - `keyboxd` connects to the GnuPG host's `keyboxd-socket`, only for a host in keyboxd mode (§3a.4);
  - `x11` connects to the X server of the host's `DISPLAY` (F-1008 BR-14);
  - `ipc` is answered in process by the credential handlers of §3.
  - **Connections open lazily:** the host side connects only when a stream opens, so a dead host path shows only on
    first use (F-1003 7.E3, BR-5).
- **Bounds** (R-79): a host connect is bounded at 10 s and then closes its stream. A stream with no traffic stays open,
  because agent sessions are long. The exec's end ends every stream.
- **Stale sockets:** a connection's socket files stay in `/tmp` after it ends, as the reference's do (F-1003 5.0 step 3).
  That's accepted, and no row asserts cleanup.
- **Secrets** (R-26): payloads are never logged. The log names only the paths and the kind (F-1003 §9's "forwarded to
  local host" line).
- **The bootstrap container** (`brief-volumes.md` §3) gets its own relay host on the bootstrap's `node`. It serves
  `ssh-agent`, `ipc` (Git and Docker credentials) and the root `known_hosts` copy (F-1002 §16, F-1003 BR-12, F-1005).
  This makes private-repository clones work, which brief-volumes left for this brief.

## 3. Phase E: before the hooks

1. **SSH agent (F-1003):**
   - the `ssh-agent` socket at `/tmp/remote-oss-ssh-auth-<uuid>.sock` (our name; BR-8 leaves the path to us), created
     whether or not a host agent exists;
   - `SSH_AUTH_SOCK` set to it, plus `REMOTE_CONTAINERS_SOCKETS` (the spec's variable name, reused per D-14);
   - the log line;
   - then the `known_hosts` copy: test, then copy, never overwrite (BR-11).
   - The relay path never goes into the container's own `Env` (BR-6, BR-7).
2. **GPG agent (F-1004):**
   - **When:** only when `gpg` is already in the container (PRE-3).
   - **Where:** the target directory comes from GnuPG in the container, never a hard-coded `~/.gnupg` (BR-12).
   - **What:** the `gpg` socket at its standard name there, and the one-time per-file copy of the keyring files.
   - **Which host, which files, and keyboxd:** §3a.
3. **Git credentials, system level (F-1002):**
   - **When:** with the setting's location `system`, as root.
   - **What:** the system `credential.helper` is set to this connection's helper string. Git resolves the file, so
     `GIT_CONFIG_SYSTEM` is honoured (BR-20).
   - **The helper:** a shell wrapper that runs `node relay-ipc.js git-credential <op>` against the `ipc` socket named
     in `REMOTE_CONTAINERS_IPC` (D-14). The host side runs the host's own `git credential fill|approve|reject` with
     `GIT_TERMINAL_PROMPT=0`, passing its stderr back (§16, 7.E4).
   - **Without the variable:** a process gets no answer (BR-11).
4. **Docker credentials (F-1005):**
   - **When:** after step 3, with the setting on.
   - **What:**
     - **The helper:** `/usr/local/bin/docker-credential-dev-containers-<uuid>`, mode 755, written as root (POST-2,
       5.0 step 5). Earlier connections' helpers stay, as the spec observes (6.2 step 3).
     - **The name:** it's the spec's visible file content, kept (D-14). No `PATH` is changed: `/usr/local/bin` is on
       it already, and a `PATH` passed through `--remote-env` would replace the probed one.
     - **The configuration:** the remote user's `~/.docker/config.json` gets the `credsStore`. It's always that file,
       whatever `DOCKER_CONFIG` says (BR-20).
     - **The program** is a shell wrapper around `node relay-ipc.js docker-credential <op>`.
   - **The checks:** the file is classified per BR-3, BR-4 and BR-12 first, and BR-15's `docker` check runs before
     the hooks.
   - **Answers:** they come from the host configuration's three sources (BR-1, BR-13). Later windows of the same
     container keep working, because each connection writes its own helper (BR-18).
5. **Display (F-1008):**
   - **X11:** an `x11` socket at `/tmp/.X11-unix/X<N>` with the per-container counter, `DISPLAY=:<N>` and
     `REMOTE_CONTAINERS_DISPLAY_SOCK`. The first session's wiring is what lifecycle commands see (BR-12).
   - **Wayland:** decided in step 1 of §1. C7 adds the host socket's bind `--mount` when
     `dev.containers.mountWaylandSocket` is on and the engine can use the path:
     - with the default local socket, yes;
     - with `DOCKER_HOST`, no;
     - on Windows with a `\\wsl.localhost\…` source, no;
     - Compose takes the mount when it accepts it, as AC-2 has it.

     Phase E then adds the symlink in `XDG_RUNTIME_DIR` (kept when the container defines it, BR-15) and
     `WAYLAND_DISPLAY`. F-0403 AC-11's Wayland bind is this.
   - **No relay:** when the relay can't be created, X11 is skipped for that session, silently (the preferred outcome
     of 7.E2).
6. **A phase-E step that fails** never fails the connection, except where a spec says so. Each spec's 7.E cases decide,
   and the default is a log line and on (F-1002 §16: "the connection never fails because of these writes").

## 3a. The GnuPG host, keyboxd and the platforms (F-1004; added 2026-12-23, cards #5877, #5878, #5879)

### 3a.1 Which host

**The rule** (F-1004 6.9's closing paragraph, §12's Remote-SSH line): the GnuPG host is the environment that runs the
dev container CLI, which is C2's engine host (`brief-wsl-engine.md` §2.1). Both halves of §3 step 2 resolve against it:
the socket and the copy. keyboxd resolves the same way. There is one exception, BR-11's local Windows window.

`gnupgHostOf(engineHost, platform, settings)` decides it once per connection, at phase E:
1. **The engine host is an SSH host:** that SSH host's account (F-1004 6.7 steps 3–4).
   - It's not the local agent. The local-agent line of §6 is F-1003's (`ssh-agent`), and `gpg` doesn't follow it.
2. **The engine host is a distro** (`executeInWSL`, a folder on a WSL share, or a `wsl+<d>` window's distro-native
   folder): that distro.
   - Linux's rules apply unchanged (6.9): the socket is made whenever `gpg` is in the container (BR-3).
   - `dev.containers.forwardWSLServices` isn't read (AC-23, AC-24).
3. **A local Windows window** (BR-11) takes the first of:
   1. **The Windows-side agent.** All four must hold:
      - a `gpgconf.exe` on the extension host's `PATH` answers `--list-dirs`;
      - its `homedir` is a drive path (`^[A-Za-z]:[\\/]`);
      - that `homedir` isn't `%USERPROFILE%\.gnupg`, compared case-insensitively with `/` read as `\`;
      - and that `homedir` exists.

      The agent isn't tested here. §3a.6's launch starts it after `Connected`, as on every host, and AC-17 has it
      start after the title, not before (proteus, amended 2026-12-23).

      Git Bash's home is never a source (AC-28, 6.11 step 5). Git's GnuPG isn't on `PATH` in a standard install, and
      the two `homedir` checks refuse it when it is.
   2. **WSL's default distro,** while `dev.containers.forwardWSLServices` is `true` (its default). D2 resolves the
      distro with no prompt. It counts when its `gpgconf --list-dirs` answers, and it is then treated as in 2.
   3. **None:** no GnuPG directory, no socket, no copy, nothing shown and no GPG log line (AC-27, 7.E6).

   **Both found:** a Windows-side agent and a distro agent at once is unobserved (BR-11). We decide for the Windows
   side, since the documentation directs Windows users to Gpg4win (§12).
4. **Otherwise** (local Linux or macOS): the local host, as before.

### 3a.2 The host's operations

One `GnupgHost` adapter per kind of host:

| Operation | Local | SSH host (C19's exec server) | Distro (area D) |
|---|---|---|---|
| `dirs()`: `gpgconf --list-dirs`, giving `homedir`, `agent-extra-socket`, `keyboxd-socket` (values percent-unescaped) | a local spawn | `execServer.spawn('gpgconf', ['--list-dirs'])` | D1 `exec(distro, '~', 'gpgconf', ['--list-dirs'])` |
| `homeExists()`: whether `homedir` is a directory | a local `stat` | `fs_stat` | D4 `runScript` (`test -d`) |
| `read(name)`: a file in `homedir`, or absent | the local file system | `fs_read` | D4 `runScript` (`cat`, absence by status) |
| `launch(component)`: `gpgconf --launch <component>`, bounded at 10 s | a local spawn | `execServer.spawn('gpgconf', ['--launch', component])` | D1 `exec(distro, '~', 'gpgconf', ['--launch', component])` |
| `exportKeys()`: `gpg --batch --armor --export`, the public keys as armored text, bounded at 10 s | a local spawn | `execServer.spawn('gpg', ['--batch', '--armor', '--export'])` | D1 `exec(distro, '~', 'gpg', ['--batch', '--armor', '--export'])` |
| `connect(path)`: one duplex stream for a relay stream | the CLI's socket primitive, with the Gpg4win/Cygwin handshake on Windows (§2) | `fs_connect` | D1 `start(distro, '~', <server node>, ['relay-connect.js', path])`, one `wsl.exe` per stream |

- **`relay-connect.js`** is ours. It connects the Unix socket named in its argument and pipes it to its stdio. It's
  shipped as text and copied beside the distro's server.
- **The distro's server `node`:** when the distro isn't the engine host (3a.1 case 3.2, a local window on Docker
  Desktop), nothing else has put a server there. So the distro adapter's first `connect` of a connection runs
  lib-server's probe, plan and transfer with no start over D4, as `brief-wsl-engine.md` §2.3 does. It's idempotent,
  so a server that remote-wsl or §2.3 already installed is found. A failed install closes the stream with one log
  line, as a dead host path does (§2).
- **The cost:** one `wsl.exe` and one `node` start per stream. No row times a burst of streams through a distro.
- **`connect` keeps §2's rules:** it's lazy (on the stream's open) and bounded at 10 s.
- **The copies** are read with `read` and written into the container through C11's exec channel, as before. Keyring
  files are small.

### 3a.3 The copy (BR-4; amends §3 step 2)

- **The files:** `pubring.kbx`, `pubring.gpg` and `trustdb.gpg`, in that order. `pubring.gpg` is new (BR-4 names it;
  #5878 adds it, with a unit row).
- **The rules, on every host:** each file is tested for in the container first and never overwritten. A file the
  GnuPG host lacks is skipped and creates nothing. That's 6.2 step 3, and on the SSH host it's the preferred outcome of
  7.E7 (AC-29).
- **In keyboxd mode** only `trustdb.gpg` is copied (BR-4a).

### 3a.4 keyboxd (BR-4a; 6.5, 6.6, 6.8)

- **Detection:** the host is in keyboxd mode when the `common.conf` in its `homedir` has a line that reads `use-keyboxd`
  once its whitespace is trimmed (6.5 step 1). A comment line doesn't count. `keyboxd-socket` in `--list-dirs` is not
  the test, because GnuPG 2.4 lists it in either mode.
- **The second relay, kind `keyboxd`.** §2's allow-list gains the kind, and C16 sets it up only in keyboxd mode.
  - **The container end:** the container's `gpgconf --list-dirs keyboxd-socket`, made with the `gpg` socket (BR-12's
    lookup).
  - **The host end:** `connect` to the host's `keyboxd-socket`.
  - **Starting keyboxd:** it starts on demand (6.5 step 1). When a `keyboxd` stream's first connect fails, the host end
    runs the host's `gpgconf --launch keyboxd` once (bounded at 10 s) and connects once more. Without that, the
    container's `gpg` would start a keyboxd of its own, which AC-22 forbids.
- **`common.conf`:** in keyboxd mode, when the container's GnuPG home has no `common.conf`, phase E writes one as the
  remote user, mode 0644.
  - **Its content** is the 12 bytes `use-keyboxd\n`. The reference's leading blank line (6.5 step 2) is an observed
    byte, not a requirement: AC-18 asks for "a `common.conf`".
  - **Test, then write:** an existing file is never touched (AC-20, AC-22).
- **Everything else follows the host's mode** (6.8's closing paragraph), except for a classic host and a container
  pre-configured for keyboxd (AC-20, 6.6; amended 2026-12-23, #5885).
  - **Why an import:** 6.6's "copy, then GnuPG migrates" is inferred, and it didn't hold. A copied `pubring.kbx`
    beside a keyboxd `common.conf` isn't read by the container's keyboxd (dike-b on #5885: GnuPG 2.4.9, job
    158889069742). So we reach 6.6's observed end state ourselves: the host's keys at their real trust, through the
    container's own keyboxd, with no `pubring.kbx`.
  - **When:** the host is classic, and the container's GnuPG home has a `common.conf` that `usesKeyboxd` reads as on.
    There's no `keyboxd` kind.
  - **In this order:**
    1. `trustdb.gpg` is copied if it's absent, as always;
    2. when the container's keyboxd store `public-keys.d/pubring.db` is absent, the host's `exportKeys()` is fed to the
       container's `gpg --batch --quiet --import`, run as the remote user in the container's GnuPG home (BR-12).
  - **The order matters:** an import before the copy would make a fresh `trustdb.gpg`, which the copy would then
    leave alone.
  - **Snapshot semantics:** the store's absence is the import's copy-if-absent, so nothing is merged into a store that
    exists (BR-4, AC-9).
  - **Not copied:** `pubring.kbx` and `pubring.gpg` (6.6 step 2).
  - **No keys to import:** when `exportKeys()` gives no bytes, the import is skipped with no log line. That's
    because `gpg --import` fails on empty input and the store would stay absent (proteus on #5889).
  - **A failed import** is one log line, and the connection goes on (§3 step 6). The key data is never logged (R-26).
  - **The rule beyond this case:** none. With a classic container, or a host in keyboxd mode, nothing is imported.
- **Each connection detects again;** nothing is remembered.
- **The exposure:** keyboxd has no restricted socket like the agent's extra socket (BR-6). So the relayed `S.keyboxd`
  lets a process in the container change the host's public keystore, not only read it.
  - **Why we build it anyway:** the spec requires the live relay (6.5 step 4, AC-16), and the reference relays the
    socket whole.
  - **No filter:** a filter of keyboxd's protocol would be ours to invent, beyond the spec (R-60).
  - **Where it's tracked:** the exposure is on the next release's risk list (the register,
    `remote-oss/remote-development` `decisions.md`, 2026-12-23).

### 3a.5 Fixtures and rows

- **keyboxd:**
  - **The launch:** `containers-agent-keyboxd` in `tools/acceptance-launches.ts`, for a new file
    `gpg-keyboxd.test.ts`, with the environment `GNUPGHOME: ${RUN_FOLDER_TOKEN}/gnupg-keyboxd`. The fixture writes
    `use-keyboxd\n` to that home's `common.conf` before its first key. AC-16, AC-18 and AC-22 run there; AC-20 has a
    classic host, so it stays in `gpg-agent.test.ts`.
  - **The images' own `common.conf`** (AC-20, AC-22) differs from ours, for example
    `# baked by the image\nuse-keyboxd\n`. The rows compare its bytes before and after, so an overwrite is red.
  - **The tools:** the host needs GnuPG 2.4.1 or later and the `keyboxd` program on the runner (on Ubuntu, the
    `keyboxd` package; proteus-b confirms the hosted image). The images need GnuPG 2.4 or later, and AC-20's image the
    `keyboxd` program too.
  - **A missing tool** gets a Tool limitation issue, never a skip without one.
- **The SSH host:** the lab SSH account's own `~/.gnupg`, since an SSH session has no `GNUPGHOME`.
  - **The key:** one key, `c5878 SSH Host <c5878@example.invalid>`, with its ownertrust set. It's distinct from the
    run's local home, which is the editor's `GNUPGHOME`.
  - **Setup:** in the row's `before`, restored in `after`. AC-29's row, which has no GnuPG home, doesn't overlap it.
- **Windows:** proteus-b says what the Windows runner has: Gpg4win (#5789), and a WSL distro with GnuPG. A missing tool
  gets a limitation issue naming the covering rows.
- **AC-24:** it takes the same path as 3a.1's case 2, since a `wsl+<d>` window's distro-native folder has that distro
  as its engine host. Its row is #5879's and is added once #4022 (the WSL-origin Reopen) merges. Until then the line
  stays `todo`.
- **Unit rows, each with a mutation:**
  - each branch of `gnupgHostOf`;
  - the Windows lookup's three cases and its two refusals (`%USERPROFILE%\.gnupg`, and a `homedir` that isn't a drive
    path);
  - keyboxd's detection (the line, a comment, no file);
  - `common.conf`'s test-then-write;
  - the three files' order and the skip;
  - the SSH and distro adapters on their fakes (the exec server's, D1's and D4f).

### 3a.6 Starting the host agent (F-1004 AC-17, section 9's Host line; added 2026-12-23, card #5822)

- **The launch:** the host half of phase E's GPG step runs the GnuPG host's `launch('gpg-agent')`, which is idempotent.
  - **When:** once per connection, on the second connection core opens through this connection's relay to the
    server: the remote extension host's, which core opens only after the management connection's handshake. So the
    agent starts after the title shows `[Dev Container: <name>]` (AC-17: "after …, not before"; section 9: 0.3 to
    1.1 s after). It isn't awaited, and there's no terminal and no command.
    - **Not the first connection** (proteus): the management connection opens as soon as the renderer has the
      resolved address, and the title is a scheduled update from the same resolve, so the two would still race.
    - **Not at `Connected`:** a launch started as the resolve returned `Connected` was read 107 ms before the title
      on #5901, so the start comes from an event that follows the title, not from a race (amended 2026-12-23).
    - **No fixed delay.**
  - **Only if** the `gpg` kind was set up on this connection, and `homeExists()` is true. A missing home gets no
    launch and no directory (6.2 step 1).
  - **A failure** is one log line, with nothing shown. 7.E1's first-use notice stays the user's signal.
- **Early use** (proteus): the relays exist before the blocking hooks (§1 step 3), so an `onCreateCommand` that signs
  can open a `gpg` stream before the tail has launched the agent.
  - **The rule:** the `gpg` kind takes §3a.4's keyboxd rule. When a stream's first connect fails, and `homeExists()`,
    the host end runs `launch('gpg-agent')` once (10 s) and connects once more.
  - **Without a home** it fails at once, as before (6.2, 7.E1).
  - **AC-17's normal order** is unchanged, since nothing opens a stream there.
- **Rows:**
  - **The unit rows:** each with a mutation:
    - the launch on core's second relay connection, whose mutations launch at `Connected` and on the first connection;
    - no home;
    - no `gpg` kind;
    - a failed launch;
    - the `gpg` kind's retry after a refused first connect, and none without a home.
  - **The acceptance row** `c5822-agent-autostart`:
    - **The read:** the agent's first sighting comes no earlier than the title's first `[Dev Container:` reading, and
      within 10 s after it. The title and the socket are both polled every 20 ms.
    - **Its red:** the phase-E mutant, by job.

## 4. Phase P: after `postCreateCommand` and dotfiles

1. **Dotfiles (F-1007):** the CLI's own step in background run 1.
   - **The options:** `--dotfiles-repository`, `--dotfiles-install-command`, `--dotfiles-target-path`, from the three
     machine settings (§5), on both background runs and never on an attach. Run 1 clones and installs. On run 2 the
     CLI finds its marker, does nothing more, and prints the "dotfiles marker found" block that AC-34 expects before
     `postStartCommand`. Without the options the CLI prints no such block (`@devcontainers/cli` 0.89.0, #5730).
   - **The target path** reaches the CLI as one word, literal wherever the CLI acts on it (AC-41, [adaptation]). Only
     a leading `~/` or a lone `~` is left to the shell. Every other character outside `[A-Za-z0-9._/+:@%,=-]` gets a
     backslash, and a new line goes in double quotes, the form that stays literal in every place the CLI's scripts
     put the path (`literalPathOf`, cli-arguments.ts). A single quote has no such form: it goes as `\'`, the clone
     lands in the folder of exactly that name and no part of the value runs, but the CLI's script then stops (exit
     126 with an install command, 2 without) and installs nothing. That's a CLI limitation we don't work around
     (ADR-0009), and the CLI's own log shows the failure. The repository and the install command go as written:
     they're machine-scope settings, which workspace and folder values can't set (F-1007 PRE-1, 6.12), so they carry
     the user's own trust or the connected machine's.
   - **What the CLI owns:** the marker first, the eight names and the single-path rule, the symlink fallback, silent
     failure (BR-3, BR-5, BR-6, BR-8).
   - **A dotfiles row that differs from the CLI** stops and comes to me. We don't fork the CLI (ADR-0009).
2. **The Git configuration copy (F-1001)**, when `dev.containers.copyGitConfig` is on:
   - **The sources:** the host's `~/.gitconfig` and `$XDG_CONFIG_HOME/git/config` at their fixed paths (BR-17), read
     through a symbolic link, with a dangling link counting as absent (BR-16).
   - **The copy:** test, then copy into `<remote-home>`, never overwriting, so dotfiles win.
   - **The cleanup:** `core.editor` is removed, and the bare `[credential]` helper is replaced, byte-exact elsewhere.
   - **The allow-list:** `gpg.ssh.allowedSignersFile` is copied (BR-15).
   - **Order:** 7.E1 and 7.E3's order of reads and writes is kept exactly. Root's files are never touched for a
     non-root user (BR-13).
   - **The tool:** all through C11's `runScript`, as the remote user.
3. **Git credentials, global level (F-1002):** with the location `global`, the global `credential.helper` is this
   connection's helper string, through Git's own global scope, so the XDG file is honoured (BR-21, F-1001 6.8).
   Nothing is written without `git` (6.10).
4. **`gh` login (F-1006)**, when `dev.containers.githubCLILoginWithToken` is on and the entry point isn't Attach
   (BR-10):
   - the host token comes from `gh auth token` in the login-shell environment of the machine that runs Docker;
   - it passes on stdin to `gh auth login --with-token` in the container, as the remote user, without `remoteEnv`;
   - it isn't awaited, and nothing is shown or logged about the outcome (BR-6, BR-18);
   - **the token** is never in argv, the log or a file of ours (R-26).

## 5. Machine-scope settings at connect

- **One reader, in C16**, for the five machine settings: the container's server `data/Machine/settings.json`, read
  through C11, then the local User value, then the default (F-1002 BR-6, F-1006 §16, F-1007).
  `dev.containers.mountWaylandSocket` is `application` scope and read normally.
- **A dev container's first connect** has no Machine file yet, so the local value applies.
- **Ruling `(ruling-2044-machine-narrows)`** (dike on #2044): the container can write its own Machine file. So for the four
  settings that send host data into the container, a Machine value can *narrow* the local User value (or the default,
  when the user set none) and never widen it:
  - `dev.containers.copyGitConfig` and `dev.containers.dockerCredentialHelper`: `false` from either place wins.
    `true` needs the local value or default to be on.
  - `dev.containers.gitCredentialHelperConfigLocation`: a local `none` wins. Otherwise the Machine value applies
    (`system`, `global` or `none`).
  - `dev.containers.githubCLILoginWithToken`: default `false`, so `true` counts only from the local User settings.
    The Machine file can turn it off, not on.

  The dotfiles settings choose only what's cloned into the container itself, with no host secret, so they're read as
  specified.

  The spec's Machine-first reading (F-1002 BR-6, F-1006 BR-7, §16) stays reference data for the widening direction
  only. The rows carry the label, and release notes gain the Deviations entry. A user who enables `gh` login only in
  Remote settings must also enable it in User settings, and the README says so.

## 6. Entry points and platforms

- **Attach (C12):**
  - phase E runs as for dev containers;
  - phase P runs, except F-1006 (BR-10);
  - F-1002 doesn't read its setting there (BR-16).
- **Recovery container windows** follow their own payload's rules: phase E and P run as in any connected window.
- **Windows** (ADR-0013):
  - the agent pipe and the Gpg4win handshake;
  - the `\\wsl.localhost` Wayland skip;
  - CRLF never introduced into a copied file (F-1001 §12).

  These are unit rows now and hosted rows later.
- **A host over SSH:** `ssh-agent` still reaches the *local* agent (F-1003 6.5), and the SSH host's Git configuration
  goes first (F-1002 BR-14). `gpg` and `keyboxd` reach the SSH host's GnuPG (F-1004 6.7, §3a). Group 16 builds them on
  C19.

## 7. A decision on string ownership

**F-1008 Q-1, option (a):** STR:S200 is F-0810's string, the detail of its "not found" dialog. No flow of F-1008 shows it,
and none of ours does. This isn't a deviation, so it has no label and no row. It's the room's proposal, taken for the
clean side, and asked of metis on the spec repo's question batch so the spec says it too.

## 8. Contracts, components, the cut and the cards

- **`components.md`:** C16 joins, owning F-1001 to F-1008. Boundary 6 gains `relay-host.js`, `relay-ipc.js`, the
  credential wrappers and the phase scripts.
- **`contracts.md`:**
  - §1 gains the relay host's framing and kinds;
  - §2 the eight-step order;
  - §3 nothing (no payload change).
- **The shutdown protocol:** the relay host's exec is one more process the lease ends.

**The cut:**

| Lines | Where |
|---|---|
| F-1001 to F-1007, r2 `todo` | this brief |
| F-1008 (38), unseeded | seeded by card 1, built here |
| r1 F-0403 AC-11 (the Wayland bind), F-0415 AC-32 (the copy between `postCreateCommand` and `postStartCommand`) | here (§3.5, §4.2) |
| the SSH-host cases (F-1003 6.5, F-1002 BR-14) | group 16 |

**Suggested cards** (daedalus), in order:
1. **The connect order and the seed:** §1, C3's flags, F-1008's seed. It adds no feature, but it moves every family's
   hooks.
   - **The rows that must pass:** the whole containers launch, with the F-0410 failure rows, the lifecycle-terminal
     rows (F-0408, F-0415) and the progress-phase rows re-read: "Installing server" now comes before the hooks, and
     the hooks run under "Starting server".
   - **Order:** it lands after #1973's E3, the shared connect tail, or is folded into it (with daedalus).
2. **The relay host:** §2, with the codec's unit rows and one acceptance row over a loopback kind.
3. **SSH agent and `known_hosts`:** §3.1, also in the bootstrap.
4. **Git:** §3.3, §4.2, §4.3 (F-1001, F-1002), also in the bootstrap.
5. **Docker credentials:** §3.4 (F-1005), also in the bootstrap.
6. **GPG:** §3.2 (F-1004).
7. **Display:** §3.5 (F-1008).
8. **Dotfiles and `gh`:** §4.1, §4.4 (F-1007, F-1006).
