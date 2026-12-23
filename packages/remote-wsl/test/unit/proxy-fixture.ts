import type {HelperParameters} from 'lib-helper';
import type {
  ExecExited,
  LiveProcess,
  RunFailed,
  StartRequest,
  WslRunner,
} from 'lib-wsl';
import type {
  ProxyListener,
  ProxyListenPort,
  ProxySocket,
} from '../../src/proxy/proxy-helper.ts';
import {PROXY_END_POLICY} from '../../src/proxy/distro-proxy.ts';
import {RELAY_READY_MARKER} from '../../src/proxy/relay.ts';

/** The registered distro name of the rows. */
export const DISTRO = 'Ubuntu 24.04';
/** The client's commit. */
export const COMMIT = 'abc123def456';
/** The server's node inside the distro. */
export const SERVER_NODE = '/home/user/.vscode-server/bin/abc123def456/node';
/** The server's port inside the distro. */
export const SERVER_PORT = 40123;
/** The server's process id. */
export const SERVER_PROCESS_ID = 4242;
/** The connection token, a secret the rows look for. */
export const TOKEN = 'secret-token-0f3a9c';
/** The port the fake listener reports. */
export const HELPER_PORT = 49152;

/** The values a client gives the helper. */
export function helperParameters(): HelperParameters {
  return {
    endpoint: 'endpoint-1',
    nonce: 'nonce-1',
    recordFile: '/registry/wsl-proxy/record.json',
    policy: PROXY_END_POLICY,
    payload: {commit: COMMIT, distro: DISTRO, product: 'fixture'},
    options: {
      distro: DISTRO,
      serverPort: SERVER_PORT,
      serverNode: SERVER_NODE,
      serverProcessId: SERVER_PROCESS_ID,
      commit: COMMIT,
    },
  };
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

/** The bytes of `text`. */
function bytesOf(text: string): Uint8Array {
  return ENCODER.encode(text);
}

/** The text of `chunks`, joined. */
export function textOf(chunks: readonly Uint8Array[]): string {
  return chunks.map(chunk => DECODER.decode(chunk)).join('');
}

/** A connection to the helper's port, driven by a row. */
export class FakeSocket implements ProxySocket {
  /** What was written to it, in order. */
  readonly written: Uint8Array[] = [];
  /** Whether it was ended. */
  ended = false;
  /** Whether it was destroyed. */
  destroyed = false;
  private dataListener: ((chunk: Uint8Array) => void) | undefined;
  private readonly closeListeners: Array<() => void> = [];

  /** Keeps the listener of the incoming bytes. */
  onData(listener: (chunk: Uint8Array) => void): void {
    this.dataListener = listener;
  }

  /** Keeps a listener of the end. */
  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  /** Records the bytes. */
  write(data: Uint8Array): void {
    this.written.push(data);
  }

  /** Records the end. */
  end(): void {
    this.ended = true;
  }

  /** Records the destroy. */
  destroy(): void {
    this.destroyed = true;
  }

  /** The client sends `text`. */
  receive(text: string): void {
    this.dataListener?.(bytesOf(text));
  }

  /** The client's side ends. */
  close(): void {
    for (const listener of this.closeListeners) {
      listener();
    }
  }
}

/** The relay a row drives: its streams and its end. */
export class FakeRelay implements LiveProcess {
  /** What was written to it, in order. */
  readonly written: Uint8Array[] = [];
  /** Whether it was killed. */
  killed = false;
  private outputListener: ((chunk: Uint8Array) => void) | undefined;
  private errorListener: ((chunk: Uint8Array) => void) | undefined;
  private settle: (outcome: ExecExited | RunFailed) => void = () => undefined;
  /** Settles when the process ends. */
  readonly exited = new Promise<ExecExited | RunFailed>(resolve => {
    this.settle = resolve;
  });
  /** Whether it writes its marker as soon as its standard error is listened to, as a relay that reaches a server does. */
  private readonly readyOnListen: boolean;

  /** A relay that writes its marker as soon as it is listened to when `readyOnListen` holds. */
  constructor(readyOnListen = false) {
    this.readyOnListen = readyOnListen;
  }

  /** Keeps the listener of standard output. */
  onOutput(listener: (chunk: Uint8Array) => void): void {
    this.outputListener = listener;
  }

  /** Keeps the listener of standard error. */
  onError(listener: (chunk: Uint8Array) => void): void {
    this.errorListener = listener;
    if (this.readyOnListen) {
      this.error(RELAY_READY_MARKER);
    }
  }

  /** Records the bytes. */
  write(data: Uint8Array): Promise<void> {
    this.written.push(data);
    return Promise.resolve();
  }

  /** Ends the input. */
  endInput(): void {
    // A relay's input ends with its connection; nothing to record.
  }

  /** Kills the relay and ends it. */
  kill(): void {
    this.killed = true;
    this.settle({kind: 'exited', status: undefined as unknown as number});
  }

  /** The relay writes `text` to its standard error. */
  error(text: string): void {
    this.errorListener?.(bytesOf(text));
  }

  /** The relay writes `text` to its standard output. */
  output(text: string): void {
    this.outputListener?.(bytesOf(text));
  }

  /** The relay's program ends with `status`. */
  exit(status: number): void {
    this.settle({kind: 'exited', status});
  }

  /** The relay's run fails, as `wsl.exe` does when it can't run the program. */
  fail(): void {
    this.settle({
      kind: 'failed',
      failure: {kind: 'spawnFailed', detail: 'the program is not there'},
    });
  }
}

/** The runner of the rows: the relays it starts, in order, or the failure to give. */
export class FakeRunner implements Pick<WslRunner, 'start'> {
  /** The start requests, in order. */
  readonly requests: StartRequest[] = [];
  /** The relays started, in order. */
  readonly relays: FakeRelay[] = [];
  /** The failure to give instead of a start. */
  failure: RunFailed | undefined;
  /** Whether the relays it starts reach the server: they write their marker at once. */
  readyOnListen = false;

  /** Starts a relay, or gives the failure. */
  start(
    request: StartRequest,
  ): Promise<{kind: 'started'; process: LiveProcess} | RunFailed> {
    this.requests.push(request);
    if (this.failure !== undefined) {
      return Promise.resolve(this.failure);
    }
    const relay = new FakeRelay(this.readyOnListen);
    this.relays.push(relay);
    return Promise.resolve({kind: 'started', process: relay});
  }
}

/** The port the rows listen on: it keeps the connection handler and says whether it was closed. */
export class FakeListenPort implements ProxyListenPort {
  /** The port reported. */
  readonly port: number;
  /** Whether the listener was closed. */
  closed = false;
  /** The failure to give instead of a start. */
  failure: Error | undefined;
  private onConnection: ((socket: ProxySocket) => void) | undefined;

  /** A listener that reports `port`. */
  constructor(port: number = HELPER_PORT) {
    this.port = port;
  }

  /** Keeps the connection handler. */
  listen(onConnection: (socket: ProxySocket) => void): Promise<ProxyListener> {
    if (this.failure !== undefined) {
      return Promise.reject(this.failure);
    }
    this.onConnection = onConnection;
    return Promise.resolve({
      /** The port reported. */
      port: this.port,
      close: () => {
        this.closed = true;
        return Promise.resolve();
      },
    });
  }

  /** A client connects. */
  connect(): FakeSocket {
    const socket = new FakeSocket();
    this.onConnection?.(socket);
    return socket;
  }
}
