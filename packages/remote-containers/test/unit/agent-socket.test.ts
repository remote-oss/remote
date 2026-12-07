import {deepStrictEqual, rejects} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {connectAgentSocket} from '../../src/relays/agent-socket.ts';

const NEVER = new AbortController().signal;

describe('the connection to the host’s SSH agent (F-1003 5.0 step 3)', () => {
  const state: {folder: string; server: Server | undefined} = {
    folder: '',
    server: undefined,
  };

  /** The path of a socket or pipe of this test, in a folder of its own. */
  function socketPath(): string {
    return process.platform === 'win32'
      ? `\\\\.\\pipe\\remote-oss-agent-${String(process.pid)}-${path.basename(state.folder)}`
      : path.join(state.folder, 'agent.sock');
  }

  /** Listens at `socketPath()`, echoing each chunk back, until the row ends. */
  async function listening(): Promise<string> {
    const server = createServer(socket => socket.pipe(socket));
    state.server = server;
    const where = socketPath();
    await new Promise<void>(resolve => {
      server.listen(where, resolve);
    });
    return where;
  }

  beforeEach(() => {
    state.folder = mkdtempSync(path.join(os.tmpdir(), 'agent-'));
  });

  afterEach(() => {
    state.server?.close();
    state.server = undefined;
    rmSync(state.folder, {recursive: true, force: true});
  });

  it('carries bytes to the agent and its answer back, and its end closes the socket', async () => {
    const connection = await connectAgentSocket(await listening(), NEVER);
    const received = new Promise<number[]>(resolve => {
      connection.onData(bytes => {
        resolve([...bytes]);
      });
    });
    const closed = new Promise<void>(resolve => {
      connection.onClose(() => {
        resolve();
      });
    });
    connection.write(Uint8Array.of(1, 2, 3));
    const answer = await received;
    connection.destroy();
    await closed;
    deepStrictEqual(answer, [1, 2, 3]);
  });

  it('rejects when nothing listens at the path', async () => {
    await rejects(connectAgentSocket(socketPath(), NEVER));
  });

  it('rejects, and ends the socket, when the signal aborts before it connects', async () => {
    const cancellation = new AbortController();
    const where = await listening();
    const pending = connectAgentSocket(where, cancellation.signal);
    cancellation.abort();
    await rejects(pending, /cancelled/u);
  });
});
