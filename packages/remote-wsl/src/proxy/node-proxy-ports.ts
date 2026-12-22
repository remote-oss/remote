/**
 * @fileoverview The real ports of the WSL proxy client: an HTTP call to the helper's `/version` and the node helper client
 * environment. They touch the network and the process, so the rows prove the client over fakes and the acceptance rows
 * prove these.
 */

import {request as httpRequest} from 'node:http';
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
    const call = httpRequest(
      {host: PROXY_HOST, port, path: '/version', timeout: limitMilliseconds},
      response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (piece: string) => {
          body += piece;
        });
        response.on('end', () => {
          resolve(response.statusCode === 200 ? body : undefined);
        });
        response.on('error', () => {
          resolve(undefined);
        });
      },
    );
    call.on('timeout', () => {
      call.destroy();
      resolve(undefined);
    });
    call.on('error', () => {
      resolve(undefined);
    });
    call.end();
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
