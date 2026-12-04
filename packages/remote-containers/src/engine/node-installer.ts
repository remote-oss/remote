/**
 * @fileoverview The installer's download and start over `fetch`, the disk and `child_process.spawn`, with no
 * shell: the only module that opens the network for it or starts it. Each takes the Node function it calls, so the rows
 * give it fakes.
 */

import {spawn as spawnProcess} from 'node:child_process';
import {open, rename, rm} from 'node:fs/promises';
import type {DownloadHost} from './installer-download.ts';
import type {InstallerRun} from './install-docker.ts';

/** The statuses of a redirect that carries a `Location`. */
const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];

/** The size the response announced in `content-length`, or none for a header that is absent or no whole number. */
function announcedLength(header: string | undefined): number | undefined {
  const length = Number(header);
  return header !== undefined && Number.isInteger(length) ? length : undefined;
}

/**
 * The chunks of `reader` until the body ends; a response with no body has none.
 * @yields {Uint8Array} The bytes of each chunk.
 */
async function* chunksOf(
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
): AsyncGenerator<Uint8Array> {
  for (;;) {
    if (reader === undefined) {
      return;
    }
    const next = await reader.read();
    if (next.done) {
      return;
    }
    yield next.value;
  }
}

/**
 * The download over `fetchResource`, which in the editor's extension host follows its proxy settings (`http.proxy`), and
 * the files over the disk. A redirect is left to the caller, which checks where it leads.
 */
export function nodeDownloadHost(
  fetchResource: typeof fetch = fetch,
): DownloadHost {
  return {
    request: async (address, cancellation) => {
      const response = await fetchResource(address, {
        method: 'GET',
        redirect: 'manual',
        // The announced size is the size on the wire only for an unencoded body.
        headers: {'accept-encoding': 'identity'},
        signal: cancellation,
      });
      const location = response.headers.get('location');
      if (REDIRECTS.includes(response.status) && location !== null) {
        await response.body?.cancel();
        return {kind: 'redirect', location};
      }
      const reader = response.body?.getReader();
      return {
        kind: 'body',
        status: response.status,
        length: announcedLength(
          response.headers.get('content-length') ?? undefined,
        ),
        chunks: chunksOf(reader),
        stop: () => {
          void reader?.cancel().catch(() => undefined);
        },
      };
    },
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
