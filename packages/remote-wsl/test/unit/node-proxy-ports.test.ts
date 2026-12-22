import {deepStrictEqual} from 'node:assert';
import {createServer, type Server} from 'node:net';
import {nodeDistroProxyPorts} from '../../src/proxy/node-proxy-ports.ts';

/** A server on this machine that answers each connection with `reply`, or never when it is undefined. */
function serverReplying(reply: string | undefined): Promise<Server> {
  return new Promise(resolve => {
    const server = createServer(socket => {
      socket.on('error', () => undefined);
      if (reply !== undefined) {
        socket.end(reply);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      resolve(server);
    });
  });
}

/** A server that sends the header at once and then the body a byte at a time, so only a total limit cuts it. */
function serverTrickling(): Promise<Server> {
  return new Promise(resolve => {
    const server = createServer(socket => {
      socket.on('error', () => undefined);
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      const timer = setInterval(() => socket.write('a'), 40);
      socket.on('close', () => {
        clearInterval(timer);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve(server);
    });
  });
}

function portOf(server: Server): number {
  return (server.address() as {port: number}).port;
}

const PORTS = nodeDistroProxyPorts({
  runtime: 'node',
  platform: 'linux',
  script: '/extension/dist/proxy-helper.js',
  logLine: () => undefined,
});

describe('D5h the real ports of the proxy client', () => {
  it('con5-ports: /version gives the body of a 200 answer, and nothing for another status, a refused port or a silent one', async () => {
    const good = await serverReplying(
      'HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nabc123',
    );
    const refusal = await serverReplying('HTTP/1.1 404 Not Found\r\n\r\nno');
    const silent = await serverReplying(undefined);
    const trickle = await serverTrickling();
    const closed = await serverReplying(undefined);
    const closedPort = portOf(closed);
    closed.close();
    const answers = [
      await PORTS.fetchVersion(portOf(good), 1000),
      await PORTS.fetchVersion(portOf(refusal), 1000),
      await PORTS.fetchVersion(portOf(silent), 50),
      await PORTS.fetchVersion(closedPort, 1000),
      await PORTS.fetchVersion(portOf(trickle), 150),
    ];
    for (const server of [good, refusal, silent, trickle]) {
      server.close();
    }
    deepStrictEqual(answers, [
      'abc123',
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('con5-ports: the registry folder is in the temporary folder, and the script is the one given', () => {
    deepStrictEqual(
      [PORTS.folder.endsWith('remote-oss-wsl-proxy'), PORTS.script],
      [true, '/extension/dist/proxy-helper.js'],
    );
  });
});
