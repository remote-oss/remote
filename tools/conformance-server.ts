/**
 * @fileoverview The conformance replay's server source. Our build has no built-in download location for the editor's
 * server on the recorded editor, so the replay job serves the recorded commit's own server archives from a stand-in
 * host on its runner, and the package's identity file points `remote.serverDownloadBaseUrl` at it. Each archive is
 * fetched once from the editor's update service and checked against its pinned sha256. The host answers those
 * archives' paths only: any other commit, platform or path gets 404, and it never fetches anything itself.
 *
 * usage: node tools/conformance-server.ts fetch <folder>
 *          the pinned archives into <folder>, each checked against its sha256; a file already there that matches is kept
 *        node tools/conformance-server.ts serve <folder> <port> <log file>
 *          the stand-in host on 127.0.0.1:<port> until the process ends, once the archives in <folder> match their pins;
 *          prints `serving <base URL>` when it listens
 */
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  type Download,
  type PinnedHost,
  pinnedFileOf,
  startPinnedHost,
  UPDATE_SERVICE_NAME,
} from './acceptance-downloads.ts';
import {isMainModule} from './repository.ts';

/** The recorded editor's server: its commit, its quality and each served archive's sha256 by platform. */
export const PINNED_SERVER = {
  commit: '04c0d99f4fb0d8afe6ce4f0c58e31e183ac3e4b1',
  quality: 'stable',
  sha256: {
    'linux-x64':
      'e2ce35b8c0b90cf217feee9873a19c1e2ee414cf01a5989d67c87e0ef8416894',
    'linux-alpine':
      'bdf83068227f80fdb40466784a280625c5692e89e37e6e250138f72045602e83',
  },
} as const;

/** The path of the base URL the package's identity file names, below the host. */
export const BASE_PATH = '/server';

/** The address the host listens on: the replay's editor runs on the same machine. */
export const HOST_ADDRESS = '127.0.0.1';

/** An archive's path below a base URL, as our build asks for it: `/commit:<commit>/server-<platform>/<quality>`. */
export function archivePath(platform: string): string {
  return `/commit:${PINNED_SERVER.commit}/server-${platform}/${PINNED_SERVER.quality}`;
}

/** An archive's file in `folder`. */
export function archiveFile(folder: string, platform: string): string {
  return path.join(folder, `vscode-server-${platform}.tar.gz`);
}

/** Downloads `address` into memory, following its redirects; a status other than 200 fails it. */
export async function fetchBytes(address: string): Promise<Uint8Array> {
  const response = await fetch(address);
  if (response.status !== 200) {
    throw new Error(`${address}: ${String(response.status)}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** The sha256 of each archive the host serves, by the platform the update service names it for. */
export type ServerPins = Readonly<Record<string, string>>;

/** Each pinned archive in `folder`: kept when it matches its sha256, else fetched from the update service and checked. */
export async function fetchArchives(
  folder: string,
  download: Download,
  pins: ServerPins,
): Promise<string[]> {
  const files: string[] = [];
  for (const [platform, sha256] of Object.entries(pins)) {
    files.push(
      await pinnedFileOf(
        archiveFile(folder, platform),
        `https://${UPDATE_SERVICE_NAME}${archivePath(platform)}`,
        sha256,
        {download, writeFile: writeFileSync},
        `the server archive for ${platform} does not match its pinned sha256`,
      ),
    );
  }
  return files;
}

/** A download that never happens: `serve` takes only the archives `fetch` left, matching their pins. */
function notFetched(address: string): Promise<Uint8Array> {
  return Promise.reject(
    new Error(`${address} was not fetched: run fetch before serve`),
  );
}

/**
 * Starts the stand-in host on `port` for the archives in `folder`, once each matches its pin: each archive at its
 * path below the base path, and nothing else.
 */
export async function serveArchives(
  folder: string,
  port: number,
  logFile: string,
  pins: ServerPins,
): Promise<PinnedHost> {
  await fetchArchives(folder, notFetched, pins);
  return startPinnedHost({
    address: HOST_ADDRESS,
    port,
    archives: Object.fromEntries(
      Object.keys(pins).map(platform => [
        `${BASE_PATH}${archivePath(platform)}`,
        archiveFile(folder, platform),
      ]),
    ),
    logFile,
  });
}

/** The command line; gives the running host for `serve`. */
export async function main(
  argv: readonly string[],
  write: (text: string) => void,
  download: Download = fetchBytes,
  pins: ServerPins = PINNED_SERVER.sha256,
): Promise<PinnedHost | undefined> {
  const [command, folder, port, logFile] = argv;
  if (command === 'fetch' && folder !== undefined) {
    for (const file of await fetchArchives(folder, download, pins)) {
      write(`fetched ${file}\n`);
    }
    return undefined;
  }
  if (
    command === 'serve' &&
    folder !== undefined &&
    port !== undefined &&
    logFile !== undefined
  ) {
    const host = await serveArchives(folder, Number(port), logFile, pins);
    write(`serving http://${HOST_ADDRESS}:${String(host.port)}${BASE_PATH}\n`);
    return host;
  }
  throw new Error(
    'usage: conformance-server.ts fetch <folder> | serve <folder> <port> <log file>',
  );
}

if (isMainModule(import.meta.url)) {
  await main(process.argv.slice(2), text => process.stdout.write(text));
}
