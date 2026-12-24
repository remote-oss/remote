import {deepStrictEqual, rejects, strictEqual} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createConnection, Socket} from 'node:net';
import path from 'node:path';
import type {
  EndpointConnection,
  EndpointServer,
} from '../../src/endpoint/protocol.ts';
import {
  lineConnection,
  nodeEndpointPort,
} from '../../src/endpoint/node-endpoint.ts';
import {
  endpointPath,
  isEndpointPrefix,
  runtimeFolder,
} from '../../src/endpoint/path.ts';
import {readClientMessage} from '../../src/endpoint/protocol.ts';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';

describe('endpoint path', () => {
  it('uses XDG_RUNTIME_DIR on Linux', () => {
    strictEqual(
      runtimeFolder('linux', {XDG_RUNTIME_DIR: '/run/user/1000'}, '/tmp'),
      '/run/user/1000',
    );
  });

  it('uses the temporary folder on Linux without XDG_RUNTIME_DIR', () => {
    strictEqual(runtimeFolder('linux', {}, '/tmp'), '/tmp');
  });

  it('uses the temporary folder on macOS', () => {
    strictEqual(
      runtimeFolder('darwin', {XDG_RUNTIME_DIR: '/run/user/1000'}, '/var/t'),
      '/var/t',
    );
  });

  it('names the socket rh- and 16 hex digits, showing nothing of the key', () => {
    const endpoint = endpointPath(
      'linux',
      '/run',
      'ssh.connection',
      'user@host:22',
      'n1',
    );
    strictEqual(/^\/run\/rh-[0-9a-f]{16}\.sock$/.test(endpoint), true);
  });

  it('names the Windows endpoint a pipe, with the same digest and no folder', () => {
    const socket = endpointPath('linux', '/run', 'ssh', 'host', 'n1');
    const pipe = endpointPath('win32', '/run', 'ssh', 'host', 'n1');
    deepStrictEqual(
      [/^\\\\\.\\pipe\\rh-[0-9a-f]{16}$/.test(pipe), pipe.slice(-16)],
      [true, socket.slice(-21, -5)],
    );
  });

  it('names a macOS endpoint as a socket file with forward slashes', () => {
    strictEqual(
      /^\/var\/t\/rh-[0-9a-f]{16}\.sock$/.test(
        endpointPath('darwin', '/var/t', 'ssh', 'host', 'n1'),
      ),
      true,
    );
  });

  it("names the endpoint by the acquirer's own prefix when it gives one, as a socket and as a pipe", () => {
    deepStrictEqual(
      [
        /^\/run\/vscode-tunneling-[0-9a-f]{16}\.sock$/.test(
          endpointPath(
            'linux',
            '/run',
            'tunnels',
            'p',
            'n1',
            'vscode-tunneling-',
          ),
        ),
        /^\\\\\.\\pipe\\vscode-tunneling-[0-9a-f]{16}$/.test(
          endpointPath(
            'win32',
            '/run',
            'tunnels',
            'p',
            'n1',
            'vscode-tunneling-',
          ),
        ),
      ],
      [true, true],
    );
  });

  it('takes a prefix of lower-case letters, digits and dashes that ends in a dash, and nothing else', () => {
    deepStrictEqual(
      [
        'vscode-tunneling-',
        'rh-',
        'a1-',
        'Upper-',
        'no-dash',
        'a/b-',
        '-lead-',
        '',
      ].map(isEndpointPrefix),
      [true, true, true, false, false, false, false, false],
    );
  });

  it('gives each nonce its own endpoint', () => {
    strictEqual(
      endpointPath('linux', '/run', 'ssh', 'host', 'n1') ===
        endpointPath('linux', '/run', 'ssh', 'host', 'n2'),
      false,
    );
  });
});

describe('client messages', () => {
  it('reads a hello with the replies it names, a request and a stop', () => {
    deepStrictEqual(
      [
        readClientMessage({type: 'hello', nonce: 'n'}),
        readClientMessage({
          type: 'hello',
          nonce: 'n',
          understands: ['ending', 7],
        }),
        readClientMessage({type: 'hello', nonce: 'n', understands: 'ending'}),
        readClientMessage({type: 'request', requestId: 1, body: [1]}),
        readClientMessage({type: 'stop'}),
      ],
      [
        {type: 'hello', nonce: 'n', understands: []},
        {type: 'hello', nonce: 'n', understands: ['ending']},
        {type: 'hello', nonce: 'n', understands: []},
        {type: 'request', requestId: 1, body: [1]},
        {type: 'stop'},
      ],
    );
  });

  it('reads nothing from other values', () => {
    deepStrictEqual(
      [
        readClientMessage(null),
        readClientMessage({type: 'hello'}),
        readClientMessage({type: 'request', requestId: '1', body: 1}),
        readClientMessage({type: 'request', requestId: 1}),
        readClientMessage({type: 'other'}),
      ],
      [undefined, undefined, undefined, undefined, undefined],
    );
  });
});

/** A new endpoint of a helper in `folder`: its socket file, or on Windows its named pipe, as `endpointPath` names it. */
function newEndpoint(folder: string): string {
  return endpointPath(
    process.platform,
    folder,
    'endpoint-test',
    'row',
    randomBytes(8).toString('hex'),
  );
}

describe('Node.js endpoint', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'helper-endpoint-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** A server on a socket in the test folder, and a client connected to it. */
  async function connectedPair(
    onConnection: (connection: EndpointConnection) => void,
  ): Promise<{
    server: EndpointServer;
    client: EndpointConnection;
    endpoint: string;
  }> {
    const endpoint = newEndpoint(folder);
    const port = nodeEndpointPort(process.platform);
    const server = await port.listen(endpoint, onConnection);
    return {server, client: await port.connect(endpoint), endpoint};
  }

  it('exchanges messages both ways over an endpoint', async () => {
    const received: unknown[] = [];
    const {server, client} = await connectedPair(connection => {
      connection.onMessage(message => {
        connection.send({echo: message});
      });
    });
    const echoed = new Promise<void>(resolve => {
      client.onMessage(message => {
        received.push(message);
        resolve();
      });
    });
    client.send({type: 'stop'});
    await echoed;
    const closed = new Promise<void>(resolve => {
      client.onClose(resolve);
    });
    client.close();
    await closed;
    await server.close();
    deepStrictEqual(received, [{echo: {type: 'stop'}}]);
  });

  it('ends a connection that sends a line that is not JSON', async () => {
    const endpoint = newEndpoint(folder);
    const port = nodeEndpointPort(process.platform);
    let server: EndpointServer | undefined;
    let rawSocket: Socket | undefined;
    const closedByHelper = new Promise<void>(resolve => {
      void port
        .listen(endpoint, connection => {
          connection.onClose(resolve);
        })
        .then(listening => {
          server = listening;
          const socket = createConnection(endpoint);
          rawSocket = socket;
          socket.write('not json\n');
        });
    });
    await closedByHelper;
    rawSocket?.destroy();
    await server?.close();
  });

  it('drops what is sent after the connection closed', async () => {
    const received: unknown[] = [];
    const {server, client} = await connectedPair(connection => {
      connection.onMessage(message => received.push(message));
    });
    const closed = new Promise<void>(resolve => {
      client.onClose(resolve);
    });
    client.close();
    await closed;
    client.send({type: 'stop'});
    await server.close();
    deepStrictEqual(received, []);
  });

  it('closes the server although a client never ends its side', async () => {
    const endpoint = newEndpoint(folder);
    const port = nodeEndpointPort(process.platform);
    let helperSide: EndpointConnection | undefined;
    const server = await port.listen(endpoint, connection => {
      helperSide = connection;
    });
    const silent = createConnection({path: endpoint, allowHalfOpen: true});
    await new Promise<void>(resolve => {
      silent.once('connect', resolve);
    });
    await new Promise<void>(resolve => {
      setImmediate(resolve);
    });
    helperSide?.close();
    await server.close();
    silent.destroy();
  });

  it('joins a message that arrives in two pieces', () => {
    const socket = new Socket();
    const connection = lineConnection(socket);
    const received: unknown[] = [];
    connection.onMessage(message => received.push(message));
    socket.emit('data', '{"type":');
    socket.emit('data', '"stop"}\n{"type"');
    deepStrictEqual(received, [{type: 'stop'}]);
  });

  it('closes a connection whose socket fails', async () => {
    const socket = new Socket();
    const connection = lineConnection(socket);
    const closed = new Promise<void>(resolve => {
      connection.onClose(resolve);
    });
    socket.emit('error', new Error('broken pipe'));
    await closed;
  });

  it('rejects a connection when nothing listens', async () => {
    await rejects(
      nodeEndpointPort('linux').connect(path.join(folder, 'none.sock')),
    );
  });

  it('rejects listening on a path that cannot hold a socket', async () => {
    await rejects(
      nodeEndpointPort('linux').listen(
        path.join(folder, 'missing', 'rh.sock'),
        () => undefined,
      ),
    );
  });
});

/**
 * The rows over the mode of a socket file and the process's umask, which an endpoint on Windows, a named pipe, has none of
 * (ADR draft detached-helper, point 6): a Windows client runs the exchange row of the endpoint on its pipe instead.
 */
describePosixClientPaths('the mode of an endpoint\u2019s socket file', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'helper-endpoint-mode-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('makes a socket only the user can open', async () => {
    const endpoint = newEndpoint(folder);
    const port = nodeEndpointPort('linux');
    const server = await port.listen(endpoint, () => undefined);
    const mode = statSync(endpoint).mode & 0o777;
    await server.close();
    deepStrictEqual(mode, 0o600);
  });

  it('sets no owner-only mask for a Windows pipe', async function () {
    const umask = Number.parseInt(
      /^Umask:\s*([0-7]+)$/m.exec(
        readFileSync('/proc/self/status', 'utf8'),
      )?.[1] ?? '77',
      8,
    );
    if ((umask & 0o077) === 0o077) {
      this.skip();
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'endpoint-mask-'));
    try {
      const endpoint = path.join(folder, 'pipe.sock');
      const server = await nodeEndpointPort('win32').listen(
        endpoint,
        () => undefined,
      );
      const groupAndOthers = statSync(endpoint).mode & 0o077;
      await server.close();
      deepStrictEqual(groupAndOthers !== 0, true);
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
