/**
 * @fileoverview The real ports of the WSL proxy client: an HTTP call to the helper's `/version` and the node helper client
 * environment. They touch the network and the process, so the rows prove the client over fakes and the acceptance rows
 * prove these.
 */

import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {nodeClientEnvironment} from 'lib-helper';
import {
  type DistroProxyPorts,
  START_LIMIT_MILLISECONDS,
} from './distro-proxy.ts';
import {PROXY_HOST} from './node-listener.ts';

/** The answer of `GET /version` on `port` of this machine within `limitMilliseconds`, or undefined. */
function nodeFetchVersion(
  port: number,
  limitMilliseconds: number,
): Promise<string | undefined> {
  return new Promise(resolve => {
    let received = '';
    const socket = connect({host: PROXY_HOST, port});
    socket.setEncoding('utf8');
    // A total limit, not an idle one: an answer that trickles in is still cut at the limit.
    const deadline = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, limitMilliseconds);
    socket.on('connect', () => {
      socket.write(
        `GET /version HTTP/1.1\r\nHost: ${PROXY_HOST}\r\nConnection: close\r\n\r\n`,
      );
    });
    socket.on('data', (piece: string) => {
      received += piece;
    });
    socket.on('close', () => {
      clearTimeout(deadline);
      const [head = '', ...body] = received.split('\r\n\r\n');
      resolve(
        head.startsWith('HTTP/1.1 200') ? body.join('\r\n\r\n') : undefined,
      );
    });
    socket.on('error', () => {
      resolve(undefined);
    });
  });
}

/** The real ports: `runtime` is the editor's executable, which runs the bundled `script` of the helper. */
export function nodeDistroProxyPorts(parts: {
  runtime: string;
  /** The Node platform of the window, read in the composition root. */
  platform: string;
  script: string;
  logLine: (line: string) => void;
}): DistroProxyPorts {
  return {
    environment: nodeClientEnvironment(
      parts.runtime,
      {
        helloLimitMilliseconds: 2000,
        startLimitMilliseconds: START_LIMIT_MILLISECONDS,
        retryMilliseconds: 100,
      },
      parts.platform,
    ),
    folder: path.join(tmpdir(), 'remote-oss-wsl-proxy'),
    script: parts.script,
    fetchVersion: nodeFetchVersion,
    logLine: parts.logLine,
  };
}
