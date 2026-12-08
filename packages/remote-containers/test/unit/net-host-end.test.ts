import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';
import {connectToDisplay} from '../../src/relays/net-host-end.ts';
import type {HostEnd} from '../../src/relays/relay-session.ts';

const NEVER = new AbortController().signal;

/** The message of the failure `attempt` ends in, or that it connected. */
async function failureOf(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt;
    return 'connected';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** A server that answers each connection's bytes with the same bytes upper-cased, listening on `where`. */
async function serving(
  where: string | {port: number; host: string},
): Promise<{server: Server; close: () => void; sockets: Socket[]}> {
  const sockets: Socket[] = [];
  const server = createServer(socket => {
    sockets.push(socket);
    socket.on('data', data => {
      socket.write(data.toString().toUpperCase());
    });
  });
  await new Promise<void>(resolve => {
    if (typeof where === 'string') {
      server.listen(where, resolve);
    } else {
      server.listen(where.port, where.host, resolve);
    }
  });
  return {
    server,
    sockets,
    close: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    },
  };
}

/** The TCP target of a display on the loopback address that `server` listens on. */
function tcpTargetOf(server: Server): {
  kind: 'tcp';
  host: string;
  port: number;
} {
  const {port} = server.address() as AddressInfo;
  return {kind: 'tcp', host: '127.0.0.1', port};
}

/** What `end` heard until it closed, after it was sent `text`. */
function heardAfterSending(end: HostEnd, text: string): Promise<string> {
  return new Promise(resolve => {
    let heard = '';
    end.onData(bytes => {
      heard += new TextDecoder().decode(bytes);
      end.end();
    });
    end.onClose(() => {
      resolve(heard);
    });
    end.write(new TextEncoder().encode(text));
  });
}

describe('the host end of a display connection (F-1008)', () => {
  describePosixClientPaths('a Unix socket target', () => {
    it('F-1008 AC-1: a Unix socket target connects, carries bytes both ways and ends with the stream', async () => {
      const folder = mkdtempSync(path.join(tmpdir(), 'x11-'));
      const there = await serving(path.join(folder, 'X0'));
      try {
        const end = await connectToDisplay(
          {kind: 'unix', path: path.join(folder, 'X0')},
          NEVER,
        );
        deepStrictEqual(await heardAfterSending(end, 'hello'), 'HELLO');
      } finally {
        there.close();
        rmSync(folder, {recursive: true, force: true});
      }
    });
  });

  it('F-1008 AC-23: a TCP target connects to its host and port', async () => {
    const there = await serving({port: 0, host: '127.0.0.1'});
    try {
      const end = await connectToDisplay(tcpTargetOf(there.server), NEVER);
      deepStrictEqual(await heardAfterSending(end, 'x11'), 'X11');
    } finally {
      there.close();
    }
  });

  it('F-1008 AC-23: a write that fills the socket’s buffer answers that it wants no more, and the host end says when the socket drained', async () => {
    const held: Socket[] = [];
    const server = createServer(socket => {
      socket.pause();
      held.push(socket);
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const end = await connectToDisplay(tcpTargetOf(server), NEVER);
      const drained = new Promise<string>(resolve => {
        end.onDrain(() => {
          resolve('drained');
        });
      });
      const chunk = new Uint8Array(1024 * 1024);
      for (let written = 0; end.write(chunk); written += 1) {
        if (written > 256) {
          throw new Error('256 MiB were taken without a request to wait');
        }
      }
      for (const socket of held) {
        socket.resume();
      }
      deepStrictEqual(await drained, 'drained');
      end.end();
    } finally {
      for (const socket of held) {
        socket.destroy();
      }
      server.close();
    }
  });

  it('F-1008 AC-12, #4211: a target that nothing listens on rejects, whichever form it is, a Unix path on a Windows client included', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'x11-'));
    try {
      const refused = await Promise.all([
        failureOf(
          connectToDisplay(
            {kind: 'unix', path: path.join(folder, 'X9')},
            NEVER,
          ),
        ),
        failureOf(
          connectToDisplay({kind: 'tcp', host: '127.0.0.1', port: 1}, NEVER),
        ),
      ]);
      deepStrictEqual(
        refused.map(message => /ENOENT|ECONNREFUSED/.test(message)),
        [true, true],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('F-1008 AC-12: a connection that is cancelled while it is made rejects', async () => {
    const there = await serving({port: 0, host: '127.0.0.1'});
    try {
      const cancellation = new AbortController();
      const attempt = failureOf(
        connectToDisplay(tcpTargetOf(there.server), cancellation.signal),
      );
      cancellation.abort();
      deepStrictEqual(await attempt, 'the connection was cancelled');
    } finally {
      there.close();
    }
  });
});
