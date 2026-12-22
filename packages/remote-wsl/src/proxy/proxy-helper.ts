/**
 * @fileoverview The WSL proxy helper (D5h, brief-wsl-connect §4): a process of its own that holds one `127.0.0.1` port for
 * a registered distro, relays each connection into the distro through one `wsl.exe`, answers `GET /version` itself, and
 * stops the server five seconds after the last window has gone. Its claim record holds the nonce and the endpoint only:
 * the connection token reaches it over the first lease and is served over the others, and is never written down.
 */

import {
  type EndpointPort,
  type HelperParameters,
  type MessageHandler,
  type PlainData,
  type RegistryFilePort,
  type Scheduler,
  serve,
  type ServeEnd,
} from 'lib-helper';
import type {HostChannel} from 'lib-host';
import type {LiveProcess, WslRunner} from 'lib-wsl';
import {RELAY_READY_MARKER, RELAY_TEXT} from './relay.ts';
import {serverStopRequest, serverStopResult} from './server-stop.ts';

/** The most relays that run at once: each one starts a process before the server checks the token. */
const MAXIMUM_RELAYS = 32;

/** The longest a relay may take to write its readiness marker, in milliseconds. */
export const READY_LIMIT_MILLISECONDS = 10_000;

/** The end action the policy names: stop the server of the distro. */
export const STOP_SERVER_ACTION = 'stopServer';

/** How long the helper waits after its last lease before it stops the server, in milliseconds. */
export const END_GRACE_MILLISECONDS = 5000;

/** The longest the stop action may take, in milliseconds: the script's own five seconds and the start of `wsl.exe`. */
export const STOP_ACTION_BOUND_MILLISECONDS = 7000;

/** The longest first line of a connection that is looked at for `GET /version`, in bytes. */
const FIRST_LINE_LIMIT = 4096;

const VERSION_REQUEST = /^GET \/version(?: |\?|$)/;

/** The start values the client gives the helper in `HelperParameters.options`. */
export interface ProxyHelperOptions {
  /** The registered name of the distro. */
  distro: string;
  /** The server's TCP port inside the distro. */
  serverPort: number;
  /** The server's node, which runs the relays and which the stop checks. */
  serverNode: string;
  /** The server's process id, which the end stops. */
  serverProcessId: number;
  /** The client's commit, which `/version` answers. */
  commit: string;
}

/** The start values in `options`, or why they are not usable. */
export function proxyHelperOptions(
  options: HelperParameters['options'],
): ProxyHelperOptions {
  const {distro, serverPort, serverNode, serverProcessId, commit} = options;
  if (
    typeof distro !== 'string' ||
    typeof serverNode !== 'string' ||
    typeof commit !== 'string' ||
    typeof serverPort !== 'number' ||
    typeof serverProcessId !== 'number'
  ) {
    throw new Error('the proxy helper was started without its values');
  }
  return {distro, serverPort, serverNode, serverProcessId, commit};
}

/** One connection to the helper's port. */
export interface ProxySocket {
  /** Calls `listener` with each piece that arrives; a socket has one listener. */
  onData(listener: (chunk: Uint8Array) => void): void;
  /** Calls `listener` once the connection has ended. */
  onClose(listener: () => void): void;
  write(data: Uint8Array): void;
  /** Ends this side after what was written is flushed. */
  end(): void;
  destroy(): void;
}

/** The port the helper listens on. */
export interface ProxyListener {
  readonly port: number;
  close(): Promise<void>;
}

/** Where the helper listens: on `127.0.0.1` only, on a port the system gives. */
export interface ProxyListenPort {
  listen(onConnection: (socket: ProxySocket) => void): Promise<ProxyListener>;
}

/** What the helper runs on: the real ports in the helper process, fakes in rows. */
export interface ProxyHelperEnvironment {
  parameters: HelperParameters;
  endpoints: EndpointPort;
  files: Pick<RegistryFilePort, 'read' | 'remove'>;
  clock: () => number;
  scheduler: Scheduler;
  helloLimitMilliseconds: number;
  listener: ProxyListenPort;
  /** Starts the relays: D1, the only way to `wsl.exe`. */
  runner: Pick<WslRunner, 'start'>;
  /** Runs the stop script in the distro: D4. */
  channel: Pick<HostChannel, 'runScript'>;
  logLine: (line: string) => void;
}

/** What the helper keeps in memory: the token its starter gave. */
interface HelperState {
  token: string | undefined;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('latin1');

/** The bytes of `chunks`, joined. */
function joinedBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** The reply to `GET /version`: the commit and nothing else. */
function versionResponse(commit: string): Uint8Array {
  return TEXT_ENCODER.encode(
    `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${String(
      TEXT_ENCODER.encode(commit).length,
    )}\r\nConnection: close\r\n\r\n${commit}`,
  );
}

/** What arrived on a socket before the relay was ready, and where it goes once it is. */
interface Stream {
  pending: Uint8Array[];
  sink: ((chunk: Uint8Array) => void) | undefined;
}

/** Relays the sockets into the distro, up to the cap, and answers `/version`. */
class Relays {
  private active = 0;
  private readonly processes = new Set<LiveProcess>();
  private readonly options: ProxyHelperOptions;
  private readonly environment: ProxyHelperEnvironment;
  private readonly cancellation = new AbortController();

  constructor(
    options: ProxyHelperOptions,
    environment: ProxyHelperEnvironment,
  ) {
    this.options = options;
    this.environment = environment;
  }

  /** Takes a connection: it is a version request or a relayed stream, by its first line. */
  accept(socket: ProxySocket): void {
    const stream: Stream = {pending: [], sink: undefined};
    let decided = false;
    socket.onData(chunk => {
      if (stream.sink !== undefined) {
        stream.sink(chunk);
        return;
      }
      stream.pending.push(chunk);
      if (decided) {
        return;
      }
      const bytes = joinedBytes(stream.pending);
      const lineEnd = bytes.indexOf(10);
      if (lineEnd < 0 && bytes.length < FIRST_LINE_LIMIT) {
        return;
      }
      decided = true;
      const firstLine = TEXT_DECODER.decode(
        bytes.subarray(0, lineEnd < 0 ? bytes.length : lineEnd),
      );
      if (VERSION_REQUEST.test(firstLine)) {
        socket.write(versionResponse(this.options.commit));
        socket.end();
        return;
      }
      void this.relay(socket, stream);
    });
  }

  /** Ends every relay and refuses the rest. */
  stop(): void {
    this.cancellation.abort();
    for (const process of this.processes) {
      process.kill();
    }
  }

  private async relay(socket: ProxySocket, stream: Stream): Promise<void> {
    if (this.active >= MAXIMUM_RELAYS) {
      this.environment.logLine(
        `a connection was closed: ${String(MAXIMUM_RELAYS)} relays are running`,
      );
      socket.destroy();
      return;
    }
    this.active += 1;
    try {
      await this.run(socket, stream);
    } finally {
      this.active -= 1;
    }
  }

  private diagnosed = 0;

  private async diagnose(): Promise<void> {
    if (this.diagnosed >= 2) {
      return;
    }
    this.diagnosed += 1;
    const {serverProcessId, serverPort} = this.options;
    const script = [
      `echo "pid ${String(serverProcessId)}:"; ps -o pid,ppid,pgid,sid,stat,etime,args -p ${String(serverProcessId)} 2>&1`,
      'echo "listening:"; (ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null || cat /proc/net/tcp) | head -20',
      `echo "port ${String(serverPort)} hex:"; grep -i ":$(printf %04X ${String(serverPort)}) " /proc/net/tcp /proc/net/tcp6 2>&1 | head`,
      'echo "servers:"; ps -eo pid,ppid,stat,etime,args | grep -i "[s]erver-main\\|[c]odium\\|[n]ode" | head -10',
      'echo "logs:"; for f in "$HOME"/.vscodium-server*/.*.log; do echo "== $f"; tail -n 25 "$f"; done 2>&1 | tail -60',
      'echo "whoami: $(id)"; echo "netns: $(readlink /proc/self/ns/net)"; echo "server netns: $(readlink /proc/' +
        String(serverProcessId) +
        '/ns/net 2>&1)"',
    ].join('; ');
    const started = await this.environment.runner.start({
      distro: this.options.distro,
      program: '/bin/sh',
      programArguments: ['-c', script],
      environment: {},
      cancellation: this.cancellation.signal,
    });
    if (started.kind === 'failed') {
      this.environment.logLine(
        `proof: the diagnosis could not start: ${started.failure.kind}`,
      );
      return;
    }
    let text = '';
    started.process.onOutput(chunk => {
      text += TEXT_DECODER.decode(chunk);
    });
    started.process.onError(chunk => {
      text += TEXT_DECODER.decode(chunk);
    });
    await started.process.exited;
    this.environment.logLine(`proof: diagnosis:\n${text}`);
  }

  private async run(socket: ProxySocket, stream: Stream): Promise<void> {
    const {logLine, runner, scheduler} = this.environment;
    const {distro, serverNode, serverPort} = this.options;
    const started = await runner.start({
      distro,
      program: serverNode,
      programArguments: ['-e', RELAY_TEXT, String(serverPort)],
      environment: {},
      cancellation: this.cancellation.signal,
    });
    if (started.kind === 'failed') {
      logLine(`a relay could not start: ${started.failure.kind}`);
      socket.destroy();
      return;
    }
    const {process} = started;
    this.processes.add(process);
    const state = {finished: false};
    const cancelReady = scheduler.setTimer(READY_LIMIT_MILLISECONDS, () => {
      logLine('a relay was closed: it was not ready in time');
      finish();
    });
    function finish(): void {
      state.finished = true;
      cancelReady();
      process.kill();
      socket.destroy();
    }
    let ready = false;
    let seen = '';
    process.onError(chunk => {
      if (ready) {
        return;
      }
      seen += TEXT_DECODER.decode(chunk);
      if (!seen.includes(RELAY_READY_MARKER)) {
        return;
      }
      ready = true;
      cancelReady();
      for (const piece of stream.pending.splice(0)) {
        void process.write(piece);
      }
      stream.sink = piece => {
        void process.write(piece);
      };
    });
    let outBytes = 0;
    let firstOutput = '';
    process.onOutput(chunk => {
      outBytes += chunk.length;
      if (firstOutput.length < 160) {
        firstOutput += TEXT_DECODER.decode(chunk).slice(0, 160);
      }
      if (ready) {
        socket.write(chunk);
      }
    });
    socket.onClose(() => {
      if (!state.finished) {
        finish();
      }
    });
    const outcome = await process.exited;
    if (!ready) {
      void this.diagnose();
    }
    logLine(
      `proof: a relay ended: ready ${String(ready)}, outcome ${JSON.stringify(outcome)}, its stderr ${JSON.stringify(seen.slice(0, 300))}, ${String(outBytes)} bytes out, first ${JSON.stringify(firstOutput.split('\r\n')[0] ?? '')}`,
    );
    this.processes.delete(process);
    cancelReady();
    if (!state.finished) {
      socket.end();
    }
  }
}

/** The answer to one lease request: the token comes in once, and goes out with the port to every lease. */
function answerLease(
  state: HelperState,
  options: ProxyHelperOptions,
  port: number,
  body: PlainData,
): PlainData {
  const request = body as {kind?: unknown; token?: unknown};
  if (request.kind === 'provision') {
    if (typeof request.token !== 'string') {
      throw new Error('provision needs a token');
    }
    state.token ??= request.token;
    return {};
  }
  if (request.kind === 'info') {
    return {port, token: state.token ?? '', commit: options.commit};
  }
  throw new Error('unknown request');
}

/** The handler of the lease requests, and of the end action. */
function leaseHandler(
  state: HelperState,
  options: ProxyHelperOptions,
  port: number,
  environment: ProxyHelperEnvironment,
): MessageHandler {
  return {
    onRequest: body =>
      Promise.resolve().then(() => answerLease(state, options, port, body)),
    runAction: async () => {
      const outcome = await environment.channel.runScript(
        serverStopRequest(
          options.serverProcessId,
          options.serverNode,
          AbortSignal.timeout(STOP_ACTION_BOUND_MILLISECONDS),
        ),
        () => undefined,
      );
      environment.logLine(
        outcome.kind === 'exited'
          ? `the server stop ended: ${serverStopResult(outcome.status)}`
          : `the server stop failed: ${outcome.failure.kind}`,
      );
    },
  };
}

/**
 * Serves until the end policy or a stop ends the helper: it listens first, so a lease that asks for the port finds it,
 * and closes the port and the relays when it ends. A port that cannot be listened on ends the helper with the error,
 * before any lease.
 */
export async function runProxyHelper(
  environment: ProxyHelperEnvironment,
): Promise<ServeEnd> {
  const options = proxyHelperOptions(environment.parameters.options);
  const state: HelperState = {token: undefined};
  const relays = new Relays(options, environment);
  const listener = await environment.listener.listen(socket => {
    relays.accept(socket);
  });
  try {
    return await serve({
      ...environment.parameters,
      files: environment.files,
      handler: leaseHandler(state, options, listener.port, environment),
      port: environment.endpoints,
      clock: environment.clock,
      scheduler: environment.scheduler,
      helloLimitMilliseconds: environment.helloLimitMilliseconds,
      logLine: environment.logLine,
    });
  } finally {
    relays.stop();
    await listener.close();
  }
}
