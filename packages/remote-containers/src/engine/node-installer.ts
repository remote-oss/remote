/**
 * @fileoverview The installer's download and start over Node's `https`, the disk and `child_process.spawn`, with no
 * shell: the only module that opens the network for it or starts it. Each takes the Node function it calls, so the rows
 * give it fakes.
 */

import {spawn as spawnProcess} from 'node:child_process';
import {open, rename, rm} from 'node:fs/promises';
import {request as httpsRequest} from 'node:https';
import type {DownloadHost, DownloadResponse} from './installer-download.ts';
import type {InstallerRun} from './install-docker.ts';

/** The statuses of a redirect that carries a `Location`. */
const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];

/** The size the response announced in `content-length`, or none for a header that is absent or no whole number. */
function announcedLength(header: string | undefined): number | undefined {
  const length = Number(header);
  return header !== undefined && Number.isInteger(length) ? length : undefined;
}

/** The download over `request`, and the files over the disk. */
export function nodeDownloadHost(
  request: typeof httpsRequest = httpsRequest,
): DownloadHost {
  return {
    request: address =>
      new Promise<DownloadResponse>((resolve, reject) => {
        const call = request(address, {method: 'GET'}, response => {
          const status = response.statusCode ?? 0;
          const location = response.headers.location;
          if (REDIRECTS.includes(status) && location !== undefined) {
            response.resume();
            resolve({kind: 'redirect', location});
            return;
          }
          resolve({
            kind: 'body',
            status,
            length: announcedLength(response.headers['content-length']),
            chunks: response,
            stop: () => {
              response.destroy();
            },
          });
        });
        call.once('error', reject);
        call.end();
      }),
    create: async path => {
      const handle = await open(path, 'w', 0o600);
      return {
        write: async chunk => {
          await handle.write(chunk);
        },
        close: () => handle.close(),
      };
    },
    rename,
    remove: path => rm(path, {force: true}),
  };
}

/**
 * Starts the program at `file` with no arguments and no shell, and gives its run once it started. A program that cannot
 * start gives a run whose exit rejects with the reason.
 */
export function spawnInstaller(
  file: string,
  start: typeof spawnProcess = spawnProcess,
): Promise<InstallerRun> {
  return new Promise(resolve => {
    const child = start(file, [], {shell: false, stdio: 'ignore'});
    const exited = new Promise<number>((done, failed) => {
      child.once('error', failed);
      child.once('close', (code: number | null) => {
        done(code ?? 1);
      });
    });
    child.once('spawn', () => {
      resolve({exited});
    });
    child.once('error', () => {
      resolve({exited});
    });
  });
}
