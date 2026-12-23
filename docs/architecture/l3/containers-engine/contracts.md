# Contracts: Remote - Containers, release 1

Status: ruled by athena (architect), 2026-10-14, for `brief-release-1.md` (D-87) and `components.md`. Cards cite these
sections. A builder doesn't change a contract; a question goes to the architect.

## 1. C11 exec channel (a lib-host `HostChannel`)

`execChannelOf(engine: EngineHost, containerId: string, user: string): HostChannel`

| Operation | Rule |
|---|---|
| `runScript` | `docker exec -i --user <user> [-e NAME …] <containerId> sh -c '<prelude>'` for `posixShell`, where `<prelude>` is lib-host's `preludeCommand(<script byte count>)` (`eval "$(dd bs=1 count=<n> 2>/dev/null)"`; measured on BusyBox ash, dash and bash; `sh -s` gives a script's input to the shell on ash and dash). No `powershell` in release 1 (`spawnFailed`). stdin carries exactly the script's bytes, then `ScriptInput` (a text, or a local file's bytes, unchanged), then it is closed; only the byte count is in argv. Each stdout line goes to `onLine` in order before the outcome settles. The exit status is the outcome's `status`. **Environment values are passed as `-e NAME` with the value in the `docker` process's own environment, never `-e NAME=value`**, so no value appears in `docker`'s argv or in `ps` (R-26). |
| `copyToHost` | streams a one-file tar archive of `localFile` into `docker exec -i --user <user> <containerId> tar -x -C <dir>`, renamed to `remotePath`'s basename (F-1402 §6: the archive is piped, never `docker cp` from a path the engine reads). A container without `tar` is `copyToolMissing`. |
| `identity` | the container id. |
| `platformHint` | `linux`. |
| `clientPathOnHost` | not implemented (a container never reads a client path directly). |

**Failures:** a `docker` that can't start is `spawnFailed`; a container that stopped or vanished during an operation
(exit 125, or a stderr line that **starts with** the Docker client's own `Error response from daemon:` or `Error: No such container:`, never a line that merely contains such words, since a script's own stderr is merged into the same stream (amended 2026-10-14, iris and triton on #808), or exit 137 or 143 with an empty stderr while one `docker inspect` through the same `EngineHost` says the container no longer runs; measured on Docker 29.9, amended 2026-10-14 on #808) is `channelClosed`; an abort is `cancelled`. The
channel never retries.

**The exec dialer:** `execDialer(engine, containerId, user, relayScriptPath): Dialer` (lib-forwarding's `Dialer`).
Each `dial({kind: 'port', port})` runs `docker exec -i --user <user> <containerId> <node> <relayScriptPath> <port>`,
where `<node>` is the installed server's own `node` (its install folder's root), and returns a `Duplex` over the exec
process's stdin and stdout. The relay script (shipped as text, written into the container by the install step beside
the server, owned by the remote user, mode 0644) connects to `127.0.0.1:<port>` and pipes both ways; it exits when either
side ends. `{kind: 'socket'}` is refused in release 1.

**The relay host (C16; brief-personalization §2, #2086):** `startRelayHost(dependencies, request)` in
`relays/relay-host.ts`, called in the connect's phase E (§2 step 5) with the connect's kinds. With no kind it runs
nothing and gives no variables. Otherwise it writes `relay-host.js` into the server's data folder through this channel
(as the relay script is, mode 0644, under a name that follows its text) and runs `docker exec -i --user <remote user>
<containerId> <node> <relay-host.js> <argument> …`, one argument per kind. The relay host makes a folder of its own under
`/tmp` (random name, mode 0700, the remote user's), and an argument names a kind (`[a-z][a-z0-9-]*`) whose next character
picks the form: `<kind>` is `<kind>.sock` in that folder, mode 0600, and a kind that cannot be bound ends the relay host;
`<kind>@<prefix>` is a socket of its own, `<prefix><N>` for the lowest number `N` free by exclusive creation (a file, a link
or a pipe of that name is passed over); `<kind>=<path>` is exactly the absolute `<path>` (F-1004 BR-12), mode 0600, with
the folders missing on the way made mode 0700 and existing ones keeping their mode. At `<path>` any socket, answering or not, is removed and the socket bound (after an `EADDRINUSE` once more), so the most
recent connect or reload holds the path; anything that is no socket (a file, a folder, a link even to a socket, a pipe) is
left as it is. A kind of the two last forms that cannot be bound is
left out with one log line naming its kind and path, and the others go on. The `ready` frame's payload is the folder, then
one line `<kind>=<path>` for each socket of the two last forms that is bound, so the connect knows which kinds are served;
those sockets stay when the relay host ends. The connect waits for its `ready` frame, at most 10 s (R-79); one that ends,
isn't ready in time or is cancelled first fails the start, which C10 logs, and the connect goes on with no relays. Its process lives as long
as the window's connection, and a connect that fails after phase E ends it.

- **Frames** (ours, R-27), on the exec's standard streams both ways: a type byte, a stream number (32-bit,
  big-endian), a payload length (32-bit, big-endian), then the payload.

  | Type | Byte | Stream | Payload |
  |---|---|---|---|
  | `open` | 1 | the new stream, from 1 | the kind's name, not empty |
  | `data` | 2 | an open stream | the bytes, at most 64 KiB |
  | `close` | 3 | an open stream | empty |
  | `ready` | 4 | 0 | empty; sent once, when every socket listens |

  Only the relay host opens streams: each connection accepted on a socket is a new number and an `open` of its socket's
  kind. Either side may send `data` and `close`.
- **The extension's checks** (the frames are untrusted): a payload over 64 KiB, an unknown type, a payload or stream
  its type doesn't allow, an `open` of a kind this connection didn't set up, or an `open` of a stream number in use ends
  the relay host, every stream closed, with one log line. An `open` beyond 64 open streams is closed at once, with one
  log line. Backpressure holds both ways: a host end that wants no more pauses the exec's output until it drains.
- **Host ends:** a stream's host end connects when its `open` arrives, bounded at 10 s, after which the stream closes;
  the bytes before it connects wait, with the exec's output paused. Payloads are never logged; the log names kinds and
  paths only (R-26).
- **Kinds:** each personalization card adds its own, with its variable. The harness's `echo` (its host end writes back
  what it reads, variable `REMOTE_OSS_RELAY_ECHO_SOCK`) exists only while `REMOTE_OSS_ACCEPTANCE=1` and
  `REMOTE_OSS_ACCEPTANCE_RELAY_ECHO=1`.
- **The `gpg` kind** (F-1004, card #5719): its socket is the exact path (`<kind>=<path>`) that the container's own
  `gpgconf --list-dirs agent-socket` prints, run as the remote user with no `-e` of the connection's environment (so a
  `GNUPGHOME` of the image's `containerEnv` counts and one of `remoteEnv` does not); one absolute line is accepted, any
  other output leaves the kind out and is logged. A container with no `gpg`, `gpgconf` or `gpg-agent` on that user's `PATH`
  gets no kind and no line. The kind sets no variable: GnuPG finds the socket by its own rules. Each stream's host end is
  the host's `gpgconf --list-dirs agent-extra-socket` (a Unix socket; on Windows its Gpg4win or Cygwin socket file, read
  for its port and handshake). Once the relay host serves the kind, the host's `pubring.kbx` and `trustdb.gpg` that exist
  in `gpgconf --list-dirs homedir` are copied into the container's `gpgconf --list-dirs homedir` (made mode 0700), each
  mode 0600, and a file already there, a link included, is never overwritten. Two windows on one container: the window
  that connected or reloaded last holds the path, so an earlier window that closes takes nothing from it, and closing the
  latest window loses the agent until a reload (F-1004 6.13, AC-32, AC-33).
- **The `ipc` kind** (F-1002 BR-11, F-1005 BR-13, card #5712): one request line `{tool, operation, input}` from the
  container's `relay-ipc.js <tool> <subcommand>`, one answer line, then the stream closes.

  | `tool` | `operation` | Answered by | The answer |
  |---|---|---|---|
  | `git-credential`, or no `tool` | `fill`, `approve`, `reject` | the host's `git credential` | `{stdout, stderr}` |
  | `docker-credential` | `get`, `store`, `erase`, `list` | the host's Docker configuration (F-1005 BR-13) | `{stdout, stderr, status}` |

  A request whose `tool` is not a string or not in the table, or whose `operation` is not one of its tool's, is closed
  with no answer and no run. The Docker end names a registry's `credHelpers` helper first, then `credsStore`, and runs
  `docker-credential-<name>` from the host's `PATH` with the subcommand and the request on its standard input; with
  neither, `get` and `list` are answered from `auths`, and `store` and `erase` fail with status 1 (the host's file is
  only read, BR-8). A missing credential is `credentials not found in native keychain` on standard output with status 1;
  a helper that is not on the `PATH` is `Docker credential helper 'docker-credential-<name>' not found: write EPIPE.` with
  status 1. The client exits with `status`; with no variable, no answering socket or a subcommand the protocol lacks, it
  prints nothing and exits 255, which is what a caller the window did not start gets (F-1005 BR-18). The log names the
  tool's request, its operation and its status, and never the input or the answer (R-26).

## 2. C10 container connector (a lib-authority `Connector`)

`containerConnectorOf(dependencies): Connector` for the `dev-container` family only.

**`connect(input)`, in order** (F-0408 §5.0; each step reports its phase through `onPhase`):
1. Decode the payload (§3). A malformed payload fails as `Failed{kind: 'malformedAuthority', silent: false}`.
2. C2's second pre-flight check (F-0201 5.0 step 5; the first check ran before the reload, in C6's flow, and showed
   its own F-0201 dialog). It shows nothing: a failure returns its detail id (S339, S104 or S144), and the connector
   returns `Failed{userAlreadyNotified: false}` with that reason, for C8 to present as F-0202's three-button dialog
   (amended 2026-10-14, containers-03 §6.1, #842).
3. C7: for a Compose configuration, first read the model and compute the project name and the scope (F-0413; brief-compose
   §2: `compose/model.ts`, `project-name.ts`, `scope.ts`, `resolver.ts`); then find, reuse, start or create the container
   (F-0409, F-0412, F-0415), with the rebuild intent if the payload carries one (F-0405 BR-17). A model Compose rejects,
   or a project name Compose would not accept, ends the step as a setup failure (F-0410's generic dialog). The CLI is run
   with `COMPOSE_PROJECT_NAME` in its environment and `--user-data-folder <global storage>/data`. Its `up` also gets
   `BUILDX_BAKE_ENTITLEMENTS_FS=0`, unless the editor's environment sets that variable (brief-compose §3.3, #1915).
   `up` runs with `--skip-post-create` (brief-personalization §1, #2085): it runs no lifecycle command in the container
   (`onCreateCommand` and `updateContentCommand` included); `initializeCommand` still runs on the host.
4. lib-server: probe, plan and transfer over C11 with the remote-containers policy row (§5), the licence gate (R-68) and
   `installTree` from V9 when the `vscode` volume is mounted, under "Installing server" (S209). The server does not
   start yet.
5. Phase E (brief-personalization §3): the relay host (§2), the relays and their variables, and the early
   personalization. The step is empty until those cards land, and the relay variables are an empty set until then.
6. The blocking hooks, under "Starting server" (S334): C7 runs `run-user-commands --container-id <id>
   --skip-non-blocking-commands` with `--remote-env NAME=value` per relay variable. C8 classifies its outcome as it did
   `up`'s (F-0410's dialogs, S420), with the container found, and the lifecycle presenter (S085's terminal) takes its
   JSON log stream.
7. lib-server starts the server. The extension host's environment is `extensionHostEnvironmentOf(probed, relays,
   remoteEnv)`: the probed environment, then the relay variables, then `remoteEnv`, each later layer winning.
8. The host listener: choose the local port with lib-forwarding's port search, preferring the server's container
   port (F-0502 BR-3); `openRelayTunnel` with C11's exec dialer and the target `{kind: 'port', port: <container
   port>}`. The log names both ports.
9. The background, not awaited by the connect: run 1 is `run-user-commands … --stop-for-personalization`; phase P
   (brief-personalization §4, empty until its cards land) and run 2, `run-user-commands` with no stop, run only when
   run 1 succeeded: a failed `postCreateCommand` isn't marked, so run 2 would run it again. The CLI's markers skip what
   already ran. Both take the relay variables as `--remote-env`. Their
   outcome is logged, as the single background run's was; the lifecycle presenter takes their JSON log streams.
   The presenter is told how the run shows (`backgroundStarted(display)`): `terminal` for a container `prepare` made,
   and `logOnly` for an attached container that `adopt` took (F-0602 §3.3, AC-32). A `logOnly` run shows S085 from its
   first `postCreate` event until it ends, opens no "Configuring..." terminal and reveals no output surface; its output
   reaches only the Dev Containers log (card #4423).
10. Return `Connected{address: {host: '127.0.0.1', port}, connectionToken, extensionHostEnv, environmentTunnels: [],
   trusted}`, where `extensionHostEnv` is step 7's environment. `trusted` is `false` for a folder, and `true` for a clone in a volume (F-0106 BR-13's forced trust,
   brief-volumes §3.8); the family registers with `allowsTrust: true`, so lib-authority passes it on. No tunnel factory
   and no tunnel features are given to core (brief ruling 1).

**Failures** (`Failed`): the dev-container family's kinds and their presentation are C8's (F-0410). A container that
stopped or was removed while connected answers `silent: true` (F-0502's "plain NotAvailable, no dialog"), and every
other failure is presented. `retryable` is true only for a lost transport of a container that still runs (F-0502's
reconnection rules). `diagnostics` never hold the token.

**The nested resolve (brief-remote-ssh-engines §2; connect-146, #2070).** For `dev-container+…@ssh-remote+host` core calls
the outer resolver's `resolveExecServer` only, then this connector's `connect` with `context.execServer` set. The
connector takes that exec server afresh on each resolve and never keeps one across a loss: core asks the outer resolver
again on every resolve attempt, and the owner makes a new connect when its held one has ended (transport-and-server
contracts V7c). The exec server is a `WatchedExecServer`, so `onTransportLost` follows its `onTransportLost` while the
window holds it. When the outer resolver cannot serve one, core ends the chain before this connector runs, and shows the
message of remote-ssh's error.

**`cancel()`** ends C3's and C2's processes and the exec relays. **`onTransportLost`** fires when the relay's exec
process ends while the container runs, and **`onTransportClosed`** when the container stops.

**The effective engine (F-0205; containers-133, #1811).** C2 alone resolves the engine coordinate, in
`engine/effective-engine.ts`: the variables `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CERT_PATH` and
`DOCKER_TLS_VERIFY`, each from the first of `containers.environment`, `docker.environment`, the `docker.host`,
`docker.certPath` and `docker.tlsVerify` settings, and the editor's environment that holds it; no other variable of an
environment setting is taken. A host wins over a context, and a context brings its own certificates. The current context
joins only when nothing else picks the engine. C3, C11, C15 and the shutdown helper spawn with the coordinate and never
read the settings; a connected window's engine comes from its payload. C2 raises an engine-change event, with no payload, when the effective engine of a local window changes: the current context or its endpoint, when no setting or variable names the engine; C15 is its only listener.

**The nested resolve over an SSH window's exec server (F-1302 R-89; containers-174, #3245).** A resolve whose authority has an outer `ssh-remote` hop takes the exec server of that resolve's `ConnectInput.execServer`, makes the SSH host from it (`connect/ssh-connect.ts`: C2's `execServerEngineHost`, C3's `execServerCliHost` over the CLI placed beside the host's server by `placeCli`, a bridge that reads the configuration through the exec server, and the host's own path checks) and uses it for that connect alone: nothing holds an exec server across resolves, a reconnection included. The paths are the SSH host's, POSIX, as they are; the engine variables are the settings' only, since the host's own environment is the host's. A resolve with no exec server is `remoteEngine`; a host that cannot be made (no environment, no user) is `containerSetupFailed` with the reason logged. An outer hop that is not an SSH host, and a volume or attached payload with an SSH hop, stay `remoteEngine` until their own cards.

**The shutdown protocol's Compose member (F-0417; containers-144, #1912).** A window tells the shutdown helper about its connection with `register` (the folder, the configuration file and the engine coordinates), then `container` (the container and what its end owes it). An attached window registers with the container's name as its identity (`{containerName}`) and `owning: false`: it counts as a live user of its container in another connection's check, and its own end stops nothing (containers-163, #2030). A Compose configuration adds a third message, `compose`: `{connectionId, project, service, scope}`, the project name and scope that C7's resolve computed. C7 sends it before `up`, so a window still starting its services already counts. An image configuration sends no `compose`. When a Compose connection ends the helper waits 10 s and runs `docker ps` filtered by `com.docker.compose.project=<project>` with the service label in the format, then `docker kill` for each running container of the connection's scope that no other live connection uses (a connection uses a container when it is connected to it, or when it is a live connection of the same project and engine whose scope names the service; an action of `none` still counts). The primary service's container is judged like the others, so a container another live connection uses stays running even when it is the closing connection's own primary (F-0417 AC-15, BR-7; athena's 2026-11-03 ruling retired reading-1912-primary-in-use). The helper lists the project's containers with `--no-trunc`, since the windows tell it whole container ids. A live connection for the same folder and configuration on the same engine counts as holding the project even before it has said which one, so a reloading window is not stopped under. At the last close of the project it also kills the running containers of the services that earlier closes of the project left running. It calls Compose never and creates nothing; a failure is one log line and is not retried.

## 3. The `dev-container` payload (F-0501 BR-2a)

lib-authority's `containerCodec('dev-container', …)` carries the payload as an opaque string. remote-containers owns
its content:
- **The text:** lowercase hex of the UTF-8 JSON `{"hostPath": <folder>, "localDocker": false, "configFile": {"$mid": 1,
  "fsPath", "external", "path", "scheme"}}`, with `"settings": {"context": <name>}` when a non-default Docker context
  is current. Field order and spelling are F-0501's. A payload without `localDocker` reads as `false`: that's the form
  `devcontainer open --config` writes (F-1201 BR-17). The same member also holds `"host"`, `"certPath"` and
  `"tlsVerify"` (in that order, after `"context"`) when the effective engine of §2 names a host: the window is pinned
  to the engine it was opened on, and a reload, a rebuild and the window's title use it whatever the settings say then
  (F-0205 BR-19; containers-133, #1811).
  A window whose engine host is a WSL distro (brief-wsl-engine §2.4) records it as `"wslDistro": "<registered name>"`,
  the last member of `settings`, with the same pinning. A payload without it is local.
- **The rebuild intent** (C6 → C7) isn't part of the authority, which must stay stable (F-1102 §16). The reloaded
  window has another workspace identity, so its workspace state can't carry it. C6 stores it in the extension's
  `globalState` under a key of ours (R-27), keyed by the payload, with the time, before the reload. C10 takes it once at
  the start of the resolve's first attempt, clears it, and hands it to C7 in the container request, so C7 holds no
  editor state (amended 2026-10-14, containers-14 #891). An intent older than 5 minutes is cleared unused, so a rebuild never fires on
  a later, ordinary open.
- **The codec functions:** `devContainerPayloadOf(target) → string` and `devContainerTargetOf(payload) → target |
  malformed` are pure, with rows for every field and a malformed hex, JSON and shape.
- **The volume payload** (brief-volumes §2.4, group 13): a second shape for a window whose workspace is a Docker
  volume, the lowercase hex of the UTF-8 JSON `{"repositoryPath", "volumeName", "folder", "cloneInfo": {"urlToClone",
  "ref"?}, "inspectVolume"}` with the same `"settings"` member for a pinned engine. The member names are F-0701
  BR-12's, kept verbatim (F-1406, D-14); a unique volume is `"__UNIQUE__"`, and an explored volume (F-0705) has no
  `cloneInfo`. The window's URI is `vscode-remote://dev-container+<hex>/workspaces/<folder>`. `volumePayloadOf(target)`
  and `volumeTargetOf(payload) → target | undefined` are pure; the folder reader refuses a volume payload by its
  shape, so the two shapes never read each other.
- **The clone's source** (brief-volumes §2.3): one pure reader, `cloneSourceOf(input, origin)`, is the only way a
  source reaches git. Whitespace around it is removed; a source with a control character, a leading `-` or a host
  that starts with `-`, or a helper transport (`ext::`, `fd::`) is refused from either origin; from a link, `file://`,
  a local path and anything outside `https`, `http`, `ssh`, `git` and the scp form are refused too. Every git call
  takes the source as one argument after `--`, with `GIT_TERMINAL_PROMPT=0`, and a call for a source from a link
  pins `protocol.allow=never` with those four allowed.

### The `attached-container` payload (F-0601 BR-8, F-0205 BR-19)

lib-authority's `containerCodec('attached-container', …)` carries it the same way, as an opaque string.
- **The text:** lowercase hex of the UTF-8 JSON `{"containerName": "/<name>"}`, with the container's name as Docker
  keeps it, slash included. The name is the only identity: no container id is kept, so the Open Recent entries and the
  storage keys interoperate.
- **The engine:** a `"settings"` member follows `"containerName"` exactly as the dev-container payload's does:
  `"context"`, then `"host"`, `"certPath"` and `"tlsVerify"`, from the effective engine of §2; it is absent for the
  default engine.
- **A WSL window:** a last member `"cwd"` holds the distro's UNC root, `\\wsl.localhost\<distro>`.
- **The codec functions:** `attachedPayloadOf(target) → string` and `attachedTargetOf(payload) → target | malformed`
  are pure, with rows for every member and a malformed hex, JSON and shape (`src/attach/payload.ts`).

## 4. Ports C1–C8 use (all faked in unit rows)

| Port | Operations | Real adapter |
|---|---|---|
| `EngineHost` (C2) | `run(argv, {stdin?, environment?, cancellation}) → {status, stdout, stderr}`; `spawn(argv, …) → a live process` | `child_process.spawn` with `shell: false` (F-0201); `execServerEngineHost` for a window nested in an SSH window, `docker` spawned through that resolve's exec server |
| `CliHost` (C3) | `run(arguments, onJsonLine, cancellation, onStdin?) → {kind: 'ran', result: <the first stdout line, or undefined>, status: <the exit status, or null after an abort>}`, or `{kind: 'spawnFailed', message}` when the process can't start; `onStdin`, when given, gets the writer for the CLI's stdin and the run's `StdinPresentation` once the host knows it, from the preload's `remote-oss-cli-preload` marker: `echoed` when the preload loaded `node-pty` (the run's reader is a pty, which echoes), `plain` when it didn't or no marker came, and for an `echoed` run whose host can reach the process a `resize` that carries the terminal's size to the run's ptys (amended 2026-10-14 on #764, 2026-10-15 on remote-containers#124, 2026-10-16 for ADR-0011, 2026-12-10 for ADR-0011's amendment) | spawns `process.execPath` with `ELECTRON_RUN_AS_NODE=1` and `REMOTE_OSS_EDITOR_MODULES=<a JSON list: <appRoot>/node_modules.asar, then <appRoot>/node_modules>` on the bundled CLI's entry script, after the preload, which removes the variables and resolves `node-pty` from the first of the editor's folders that loads it, for this process alone (ADR-0009, ADR-0011); a marker that says why no copy loaded becomes one warning line of the log; the CLI's stdin is piped; on the local host `REMOTE_OSS_TERMINAL_SIZE` names the file each new size is written to before the CLI is sent SIGWINCH |
| `TrustPort` (C5) | `isTrusted()`, `request(message) → granted or not` | `vscode.workspace` (proposal `workspaceTrust`) |
| `ConfigFiles` (C4) | `exists`, `read`, `list` over workspace URIs | `vscode.workspace.fs` |
| `git` remotes (C4, F-0302) | the one-shot `run` of `EngineHost` over the `git` program: `git -C <folder> config --get-regexp '^remote\..*\.url$'`, arguments apart, no shell, a failure or an empty answer read as no remotes (`gitRemotesOf`) | `nodeEngineHost('git')` |
| notices and dialogs | as remote-ssh's surfaces: an adapter per surface, scripted in the harness | `vscode.window` |
| `ResolverHandle` (lib-authority, existing) | `lastResolve() → 'none' \| 'succeeded' \| 'failed'`: how this window's last settled resolve ended. C6's Switch Container shows S240 with no discovery on `'failed'` (F-0407 AC-23, `brief-views-and-commands.md` §1) | lib-authority's resolver registration (`resolver/host.ts`) |

## 5. Additions to other areas' contracts

1. **Transport contracts §5.0, the remote-containers column** (filled):
   - `downloadPlacement: clientOnly`;
   - `cache: kept`;
   - `verification: none` (until the room names one);
   - `environmentSetup: none`;
   - `requirementsCheck: bundledHelper` (containers-21, #903);
   - `allowedExtraStartOptions: [useHostProxy, forceDisableUserEnv]`: every server start runs in host-proxy mode
     (F-0503 BR-18, #122 Q6), so the container's extensions take the local proxy and, with `http.systemCertificates`, its
     certificates. Every start also passes `--force-disable-user-env` (amended 2026-10-19, proteus and athena on #737):
     core's server would otherwise source the remote user's login-shell environment itself (`buildUserEnvironment`,
     `getResolvedShellEnv` [oss]) whatever `userEnvProbe` says, so C3's probe is the only source (F-0416 BR-11 to BR-13),
     with `userEnvProbe: none` too;
   - `cleanup: onlyCurrentKeepLeftovers` (the volume is shared by every dev container);
   - `installMode: singleScript`;
   - `prefetch: none`.
2. **lib-server: `installTree`.** The install step takes an optional `installTree` (V9's `serverTree`). When it's set,
   the archive is extracted into `installTree` if that folder isn't a complete server, renamed into place only once
   extraction has finished (F-0503 5.0 step 5), and `<dataFolder>/bin/<commit>` becomes a symlink to it, created or
   kept (F-0503 BR-3). Without it, nothing changes. This is area A's code with area C's input, and it's carded with
   C10.
   **One tree per connection (amended 2026-10-14 on #806; narrowed the same day on containers-08's build):** C10 gives
   every lib-server script of a connection that takes the host lock or writes (install, start, cleanup) the same
   `installTree`, built once per connection, not once per step. Without it, such a script would take its host lock
   under `bin/<commit>`, a link into the shared tree (containers-05 R6). The probe takes no lock, and it's what
   reports the platform the tree's path needs (`cacheFolders(…, platform, true).serverTree`), so the first probe runs
   without it. When the `vscode` volume is mounted, a second probe with the tree reads `treeComplete`, and the plan
   reads that probe's facts. Without the volume there's one probe and no tree. C10's rows check `INSTALL_TREE` in the
   install, start and cleanup scripts, and its absence from the first probe.
   **The volume's shared folders (amended 2026-10-14, daedalus; the user's `scriptFailed` on a non-root image):** a fresh
   named volume is `root:root 0755`, so the remote user can't create the tree. When the volume is mounted, after the first
   probe and before the second, C10 runs one fixed script of ours over a C11 channel opened with `--user root`. For each of
   `cacheFolders`' server root, its `bin` and its `bin/<platform>` (for VSCodium `/vscode/codium-server/…`: our
   product-specific names keep our tree apart from the reference's on the shared volume, transport contracts #279) that
   **doesn't exist**, it runs `mkdir` and then `chmod 0777` on that folder. The extensions cache folder
   (`cacheFolders`' `extensionsCache`, not F-0419's observed `vscode-server/extensionsCache`) joins this step with the
   increment-2 card that uses it (corrected 2026-10-14 on #925). It never changes an existing folder's owner or mode, so F-0419 7.E4 and 7.E5 hold as
   observed: a root-only `0700` tree stays unusable, and the install then fails as observed. This is F-0419 5.0 step 6's
   layout.
   - `<platform>` is the first probe's `templatePlatformOf`, checked against `^[a-z0-9-]+$` and passed as a script
     parameter, never interpolated unchecked.
   - The script reports through our result block (ADR-0010).
   - **Superseded for security (amended 2026-12-02, daedalus; #3604, ruling-3604-server-tree and
     ruling-3604-extension-cache, athena's design check a7c0add and its amendments).** The paragraph above and F-0419
     AC-37's 0777 and BR-16's "used as is" are deviated from on purpose: any container user could rename or plant a
     commit folder, or a cached package, that another container then runs. The release notes list both deviations.
   - **The settle, top down.** The fixed root step first makes the volume root (`/vscode`) root's and closed to writes by
     any other user, so nothing under it can be renamed while the rest is settled. Then `<server>/`, `bin/` and
     `bin/<platform>/` become root 0755, and `extensionsCache-<app>/` root 1777. A link or a file in a folder's place is
     moved aside (`<name>.replaced.<pid>`), a missing folder is made, and an existing one gets owner and mode, which
     repairs a 0.1.0 volume on its first connect.
   - **The commit folder is checked before any server runs from it.** It must be a real folder of root's, holding
     nothing of another user's and nothing group or world writable, with its launcher executable. Anything else is moved
     aside as `<commit>_replaced.<pid>`, a name no install takes (F-0503 BR-6), and installed again.
   - **What was moved aside is removed without root walking a tree another user may write** (amendment to
     ruling-3604-server-tree, 2026-12-02). Every `<commit>_replaced.<digits>` entry in the platform folder, this
     connect's and any an earlier one left, is sorted by the same root step, with no chown or chmod first:
     - a link or a file is unlinked by root;
     - a tree only root may write (every entry root's, none group or world writable) is removed by root;
     - a tree whose top folder is one other user's, holding nothing a third user may write, is emptied by an exec as
       that user with the primary group of its account in `/etc/passwd` (the user's own id when it has no account or
       that group is 0), never the tree's own group, which an archive chooses; root then removes only the empty top
       folder (`rmdir`);
     - any other tree stays.

     A tree that stays is named in the log. Only our own name is touched; the reference's `{commit}_{epoch-ms}`
     partials stay.
   - **Root installs the tree alone.** The install's transfer runs over the root channel in lib-server's `treeOnly`
     mode. It keeps BR-6's staging: unpack into `{commit}_{epoch-ms}`, then rename to `{commit}` only when the launcher
     is in place. Before the rename, it gives every file of the tree to root and takes write access from every other
     user. Its lock is in the temporary folder. It makes no data folder and no link. The remote user's start makes
     `~/<data folder>/bin/<commit>` a link to the tree. Nothing writes inside `<commit>/` at run time. A failure of the
     root install itself (download, unpack, a damaged cached archive) takes the transfer's own path, a second download
     and then S034, and never falls back.
   - **No root, no shared tree.** When the container runs no command of ours as root, or the step can't settle the
     volume, the server is installed in the remote user's own data folder (the no-volume install), and the log says
     why: `the server is installed in <user>'s own folder, not the volume's shared tree, since <reason>`.
   - **The extensions cache** stays shared, but a shared package is never installed as found. The container copies it
     into its own cache, where only its user writes, and checks the SHA-256 of the copy against the checksum the gallery
     publishes for that version. Only a match is installed. On a mismatch, no published checksum, or no `sha256sum` in
     the container, the server installs the extension from the gallery, and the log says why. The container's entry is
     that copy, never a link to the shared file, which deviates from F-0419 AC-5's link. A link 0.1.0 left there is
     replaced.
3. **lib-authority:** nothing new. `Failed.silent`, `Connected.trusted` and the container codec already exist (dossier
   Q3 and Q6 are answered by them).

## 6. Rows every card keeps

- **R-26:** no token, password or secret in any argv **we** build (`docker`, `docker exec`, the CLI's) or in any log
  line or message of ours. A unit row per spawn site checks the argv against the secrets of its fixture.
  - **The CLI's own `docker run`** (athena, 2026-10-14, dike on #764): the dev container CLI passes the configuration's
    `containerEnv` to `docker run` as `-e NAME=value`. That process is the CLI's, the values are the user's own
    configuration, and changing it would mean forking the CLI (ADR-0009). It's a **documented deviation**: those values
    are briefly in that process's argv on the user's machine, and they're in the container's configuration anyway
    (`docker inspect`). The reference, which bundles the same CLI, does the same. It goes in the release notes.
  - **What C3 passes on is ours, and is scrubbed:** before any CLI log event, error message or description reaches our
    log, a failure or a dialog, C3 replaces each occurrence of the value of every editor environment variable that the
    chosen configuration references as `${localEnv:VAR}` or `${env:VAR}` (values of 8 characters or more) with that
    reference text. lib-log's standard redaction then applies, as to every line. It's a pure function with rows: a token
    in a `Run:` line and in `Command failed:` is replaced, a short value isn't, and an unreferenced variable isn't
    touched.
- **ADR-0010:** a value from a container's shell is read only between our own whole-line markers. The engine's and the
  CLI's output is read only in their documented, anchored forms (prefixes, the JSON result line, `docker inspect -f`).
  Each parser has a noisy-neighbour row.
- **No shell:** every engine and CLI spawn has `shell: false`, and a row proves a value with spaces and quotes reaches
  the program unchanged (F-0201).
- **Pure parts first:** the payload codec, the label matching (F-0409's tiers), the CLI argument builder and the
  JSON-line parser are pure modules with their own rows before any adapter is written.

## 7. C14 authoring (increment 2)

```ts
export type WizardOutcome =
  | {kind: 'written'; files: string[]; target: string}
  | {kind: 'cancelled'}
  | {kind: 'failed'; detail: string};
export function runWizard(request: {title: string; folder: string; target?: WizardTarget}, ports: WizardPorts, cancellation: AbortSignal): Promise<WizardOutcome>;
```

- The catalogue is fetched first; a failure is shown (`showCatalogueFailure`) and gives `failed`, with no screen shown before it.
- The stage list is `stagesOf(catalogue, ports)`; `walkStages` runs it. A stage returns `next` (with `shown`), `back` (with
  `keep`), `cancelled` or `done`; Back returns to the last stage that showed something, with the state it was entered with.
- After the last stage the template is written with the state's `templateArgs`, `features` and `omitPaths`, into the workspace folder
  or the store's slot (`configs/<slot>`).
- A Dockerfile-family entry the user picked is written into `build.dockerfile` (`../<entry>`) in the write's scratch folder, by a
  JSONC edit, when the template's own default names another file: `WriteRequest.adjust(scratchFolder)` runs after the apply and
  before the questions, so a Skip leaves the user's own file alone and a failure writes nothing.
- The curated table's prefix is the folder of the ids of the templates in the collection whose repository is the
  specification's (`https://github.com/devcontainers/templates`); with no such collection the flat list shows.

```ts
export interface FeatureEntry {key: string; value: Record<string, unknown>;}
export interface FeaturePicks {checked: readonly FeatureEntry[]; unchecked: readonly string[];}
export type FeatureEdit = {kind: 'edited'; text: string} | {kind: 'unchanged'} | {kind: 'notAnObject'};
export function editFeatures(text: string, picks: FeaturePicks): FeatureEdit;
export function catalogueKeyOf(entryKey: string, catalogue: readonly CatalogueFeature[]): string | undefined;
```

- `editFeatures` is the pure edit of a configuration's `"features"` object (F-0807, brief §2.4): over `jsonc-parser`'s
  `modify` and `applyEdits`, with the file's own indentation and line ends detected, it adds the checked entries (after
  every existing entry, in the order the picks give them), replaces a present key with its value, and removes the
  unchecked keys, keeping every other byte: comments, indentation, line ends and every other key. A trailing comment
  ends up after the last appended entry.
- `unchanged` is what no write gives: no `features` key and nothing picked, or a byte-identical result. `notAnObject` is
  a `features` value that is not an object (an array or a string); the caller writes nothing and opens nothing in both
  cases (BR-9, 7.E6).
- `catalogueKeyOf` is BR-1's id matching: the catalogue key of the feature whose registry, namespace and id the entry
  names under any version form; a digest-pinned reference, the same id under another registry, a bare legacy id and a
  local path name nothing.

```ts
export function configureFeaturesOf(ports: ConfigureFeaturesPorts): () => Promise<FeaturesOutcome | undefined>;
export type FeaturesOutcome =
  | {kind: 'written'; file: string} | {kind: 'unchanged'} | {kind: 'cancelled'} | {kind: 'failed'; detail: string} | {kind: 'adding'};
```

- `configureFeaturesOf` is the Configure Container Features command (F-0807, brief §2.1 to §2.3) up to the pick: it finds the
  configuration files of the window's roots that are on a disk (a local folder, or a folder of a remote window addressed on its own
  host; a virtual root is never read or written, BR-19), with F-0301's discovery (the dotfile first, then
  `.devcontainer/devcontainer.json`, then one subfolder level) and, in a local window, the folder's configuration in the store
  of user data. One file is used at once; several are picked among with F-0301's selector, where Escape or "Open File" ends the
  run. With none it shows the modal "No container configuration file found." whose "Add Files..." hands over to the wizard of
  F-0801; a file that cannot be read as JSON gives the error dialog and no pick. A call made while a run is on returns at once.
- "Add Files..." (`addFilesForFeatures`) runs F-0801's wizard for the window's folder: a saved workspace is checked as Reopen in
  Container checks it (the modal of the first problem of its folder list, Continue or Cancel), an unsaved one of several folders
  is told to be saved first, and a window of an SSH, WSL or tunnel host adds the files on that host, with no choice of location.
- `featuresRunOf` is what follows the choice of the file: the catalogue is fetched (a failure gives the error dialog
  "Command '…' resulted in an error" with the cause, and no pick); Select Features opens with no Back button and the Features the
  file lists checked (`catalogueKeyOf`); what is accepted goes to `editFeatures` as picks that name Features by their catalogue
  key, never by the key the file uses for them, the checked ones in the catalogue's order, and the text is written to the file
  where it lives, whatever an open editor holds; the file then opens as a preview at the first line and column. A file that cannot be
  written is left as it is and the error is shown. Finish writes the checked Features as `{}`; OK with a Feature checked asks
  "Keep Feature defaults or configure options?" once (`askFeatureOptions` with `alwaysAsk`, so a Feature that declares no option
  is asked about too), where Keep Defaults writes as Finish does and Configure Options walks F-0803's screens for each checked
  Feature in catalogue order, from the schema's defaults and never the file's values. Escape on the question goes into the walk,
  a second Escape or Back on its first screen ends the run with nothing written, and OK with nothing checked asks nothing.
- After a write, `versionCheckOf` (F-0807 5.0 step 8) puts the written text in a scratch folder of this machine and runs the CLI's
  `outdated` on it through C3's `outdated` (`CliBridge.outdated`: `--output-format json`, no Docker program, as it reads
  registries and not the engine), then removes the folder. What it finds is one line in the Dev Containers log; a failure of
  any step is one line too and reaches no dialog. The run does not wait for it, and a run that wrote nothing starts none. A
  window attached to a dev container needs nothing here for the rebuild prompt: C20's watch of the configuration shows it.

## 8. C4 external sources (card containers-161, F-0302; brief-repository-configurations.md)

```ts
export function mirroredPathsOf(url: string): string[];
export function mirroredCandidatesOf(ports: MirroredLookupPorts, folder: string): Promise<Candidate[]>;
export function joinedCandidates(local: readonly Candidate[], external: readonly Candidate[]): Candidate[];
```

- `mirroredPathsOf` applies BR-1's table to a remote's URL as text and refuses any path that could leave its root;
  `mirroredCandidatesOf` reads the opened folder's remotes (nothing before the folder is trusted, `git` included), finds F-0301's
  three file shapes under each root of `dev.containers.repositoryConfigurationPaths` and gives each candidate its `~`-relative path
  as its description. Its log lines name a remote's URL and the folder without the URL's userinfo (R-26).
- `joinedCandidates` is the candidate list of an opening command and of Configure Container Features: with no external candidate
  the folder's own order stands; with one, every candidate is ordered by absolute file path whatever its source, a file found twice
  counts once, and one candidate is used without a picker. A window that opens a multi-root workspace consults neither external
  source (BR-12): `ConfigurationRequest.external` is false for it, and Configure Container Features looks outside the folder only
  in a local window of one folder.
- The chosen candidate's own path is the payload's `configFile`; the reopen notification (F-0402) uses S368 whenever the folder's
  configuration is external, a stored one or a mirrored one, even when the folder has its own.
- **The reopen notification in a plain remote window (F-0402 AC-16, PRE-4, BR-16; `ruling-3015-remote-reopen`).** `offerReopen`
  skips a window only when its remote name is `dev-container` or `attached-container`; a window of `ssh-remote`, `wsl` or a
  tunnel is offered like a local one. Its roots may be of scheme `file` or `vscode-remote`. The port
  `configurationKind(root, external)` takes the whole root: a `file` root is read on this machine, as before; a `vscode-remote`
  root is read through the editor's file system (`vscode.workspace.fs`, by the root's URI path), because Dev Containers runs on
  the client (`extensionKind` ui) and the configuration is on the host (`editorListing`, `kindOfFileType`). The external sources
  stay the client's: the user data store and `dev.containers.repositoryConfigurationPaths` are read locally, whichever root is
  asked about; only the root's Git remotes are read from the host, from its `.git/config` through the editor
  (`remoteLinesOfGitConfig`), so a host folder with no committed configuration still gets the repository configuration's wording
  (AC-10) when its remote matches. The user data variant (a write to the extension's store, F-0801 AC-13) is offered in local windows only: F-0801 offers no S026 location in a remote window. "Reopen in Container" in such a window runs
  the command as from any window, and answers as it does today there until F-1302 builds the SSH path.

## 9. Host paths (`src/host-path.ts`, reading-2828-host-paths on #2828)

```ts
export interface HostPath {
  join(...parts: string[]): string;
  nameOf(value: string): string;
  equal(left: string, right: string): boolean;
  holdsSeparator(value: string): boolean;
  isAbsolute(value: string): boolean;
  resolve(base: string, relative: string): string;
}
export const WINDOWS_PATHS: HostPath;
export const POSIX_PATHS: HostPath;
export function hostPathOf(platform: string): HostPath;
export function hostPathOfFolder(folder: string): HostPath;
```

- A path is joined, named and compared as the host that holds it writes it, and no module compares or joins a host path
  any other way.
  - **A local folder in a Windows UI** (a drive letter or UNC form) is a Windows path. `join` uses `\`, `nameOf` cuts at
    either separator, and `equal` ignores case, the drive letter included, and treats `\` and `/` as one.
  - **Every other folder** (a Linux or macOS UI's own, and any folder in a container or on a remote host) is a POSIX path.
    It's joined and named at `/` and compared exactly.
- `hostPathOf(platform)` is the UI's own, used where BR-3 names a folder label by the UI's platform: the Dev Containers
  view's rows and the Details title.
- `hostPathOfFolder(folder)` tells the host from the folder's form, used where the folder itself is at hand:
  - configuration discovery's files (F-0301), whose `relative` keeps `/`;
  - the store slot of a folder (F-0302 BR-4);
  - a relative `dev.containers.dockerPath` (F-0201 AC-55): it's relative when it holds the separator of the host that
    holds the trusted folder and isn't absolute by that host's rule, and it's resolved by that host's rules. With no
    trusted folder, it's read by the rules of the platform the program runs on, `hostPathOf(platform)`. The platform
    comes from the composition root through each caller's ports (ADR-0013): `C:/x` is absolute on Windows and relative
    on Linux and macOS, where it names no program.
