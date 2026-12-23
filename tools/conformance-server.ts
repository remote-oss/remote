/**
 * @fileoverview The conformance replay's server source. Our build has no built-in download location for the editor's
 * server on the recorded editor, so the replay job serves the recorded commit's own server archives from a stand-in
 * host on its runner, and the package's identity file points its server download setting at it. Each archive is
 * fetched once from the editor's update service and checked against its pinned sha256. The host answers those
 * archives' paths only, and the paths our build asks for the same archives by: any other commit, platform or path
 * gets 404, and it never fetches anything itself.
 *
 * usage: node tools/conformance-server.ts fetch <folder>
 *          the pinned archives into <folder>, each checked against its sha256; a file already there that matches is kept,
 *          and a download that fails is tried again, up to FETCH_TRIES
 *        node tools/conformance-server.ts serve <folder> <port> <log file> [--targets]
 *          the stand-in host on 127.0.0.1:<port> until the process ends, once the archives in <folder> match their pins,
 *          and with --targets on the SSH targets' address too; prints `serving <base URL>` for each address it listens on
 *        node tools/conformance-server.ts cache-key
 *          the key the replay job caches <folder> under: the pinned commit, then each platform with its archive's sha256
 */
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  type Download,
  type PinnedHost,
  pinnedFileOf,
  startPinnedHost,
  UPDATE_SERVICE_NAME,
} from './acceptance-downloads.ts';
import {isMainModule, messageOf} from './repository.ts';

/** The recorded editor's server: its commit, its quality and each served archive's sha256 by platform. */
export const PINNED_SERVER = {
  commit: '04c0d99f4fb0d8afe6ce4f0c58e31e183ac3e4b1',
  quality: 'stable',
  sha256: {
    'linux-x64':
      'e2ce35b8c0b90cf217feee9873a19c1e2ee414cf01a5989d67c87e0ef8416894',
    'linux-alpine':
      'bdf83068227f80fdb40466784a280625c5692e89e37e6e250138f72045602e83',
    'linux-arm64':
      'bff4b363b8482055df83d8e689f455989add5fe816f54396e517d32dff5b8ac2',
  },
} as const;

/**
 * The platforms our build asks for a pinned archive by, where the update service names it otherwise, with the pinned
 * platform each one is. For a musl host our build's `${os}` is `alpine` (lib-server's probe), so an Alpine x64 host
 * asks for `server-alpine-x64`, which the update service names `server-linux-alpine` (#4502).
 */
export const ASKED_AS: Readonly<Record<string, string>> = {
  'alpine-x64': 'linux-alpine',
};

/** The path of the base URL the package's identity file names, below the host. */
export const BASE_PATH = '/server';

/** The address the host listens on: the replay's editor runs on the same machine. */
export const HOST_ADDRESS = '127.0.0.1';

/**
 * The runner's own address on the network of a run's SSH targets, the first of the runner's targets block
 * (tests/conformance/runner/encode/sshtarget.py, #3785): a target reaches the host there, since its own 127.0.0.1 is
 * the target itself. It exists only while a run's targets are up, so the replay job lets the host bind it before.
 */
export const TARGETS_ADDRESS = '10.64.0.1';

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

/** How the fetch asks again when a download fails. */
export interface FetchTries {
  /** How many tries an archive gets in all. */
  tries: number;
  /** The wait before the second try; each later try waits that much longer than the one before. */
  pauseMilliseconds: number;
}

/**
 * The fetch's tries: the update service has closed the connection during a download (#4641), and a try that brings the
 * archive is checked against its pin like any other.
 */
export const FETCH_TRIES: FetchTries = {tries: 3, pauseMilliseconds: 5000};

/**
 * `download`, tried again after a failure until `retry.tries` tries have failed: each failure but the last is written
 * with `write`, and the last is thrown. Between tries it waits with `pause`, the timer unless a row records the waits.
 */
export function retriedDownload(
  download: Download,
  retry: FetchTries,
  write: (text: string) => void,
  pause: (milliseconds: number) => Promise<unknown> = delay,
): Download {
  return async address => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await download(address);
      } catch (caught) {
        if (attempt >= retry.tries) {
          throw caught;
        }
        write(
          `try ${String(attempt)} of ${String(retry.tries)} failed for ${address}: ${messageOf(caught)}\n`,
        );
        await pause(attempt * retry.pauseMilliseconds);
      }
    }
  };
}

/** The key the replay job caches the fetched archives under: the pinned commit, then each platform and its sha256. */
export function cacheKeyOf(pins: ServerPins): string {
  return [
    'conformance-server',
    PINNED_SERVER.commit,
    ...Object.entries(pins).flat(),
  ].join('-');
}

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
 * path below the base path, and at the path our build asks for it by (ASKED_AS), and nothing else.
 */
export async function serveArchives(
  folder: string,
  port: number,
  logFile: string,
  pins: ServerPins,
  addresses: readonly string[] = [HOST_ADDRESS],
): Promise<PinnedHost> {
  await fetchArchives(folder, notFetched, pins);
  return startPinnedHost({
    addresses,
    port,
    archives: Object.fromEntries([
      ...Object.keys(pins).map((platform): [string, string] => [
        `${BASE_PATH}${archivePath(platform)}`,
        archiveFile(folder, platform),
      ]),
      ...Object.entries(ASKED_AS)
        .filter(([, platform]) => platform in pins)
        .map(([asked, platform]): [string, string] => [
          `${BASE_PATH}${archivePath(asked)}`,
          archiveFile(folder, platform),
        ]),
    ]),
    logFile,
  });
}

/** The command line; gives the running host for `serve`. `--targets` serves on `targetsAddress` too. */
export async function main(
  argv: readonly string[],
  write: (text: string) => void,
  download: Download = fetchBytes,
  pins: ServerPins = PINNED_SERVER.sha256,
  targetsAddress: string = TARGETS_ADDRESS,
  retry: FetchTries = FETCH_TRIES,
): Promise<PinnedHost | undefined> {
  const [command, folder, port, logFile, ...flags] = argv;
  const targets = flags.length === 1 && flags[0] === '--targets';
  if (command === 'cache-key' && argv.length === 1) {
    write(`${cacheKeyOf(pins)}\n`);
    return undefined;
  }
  if (command === 'fetch' && folder !== undefined) {
    const files = await fetchArchives(
      folder,
      retriedDownload(download, retry, write),
      pins,
    );
    for (const file of files) {
      write(`fetched ${file}\n`);
    }
    return undefined;
  }
  if (
    command === 'serve' &&
    folder !== undefined &&
    port !== undefined &&
    logFile !== undefined &&
    (flags.length === 0 || targets)
  ) {
    const addresses = targets ? [HOST_ADDRESS, targetsAddress] : [HOST_ADDRESS];
    const host = await serveArchives(
      folder,
      Number(port),
      logFile,
      pins,
      addresses,
    );
    for (const address of addresses) {
      write(`serving http://${address}:${String(host.port)}${BASE_PATH}\n`);
    }
    return host;
  }
  throw new Error(
    'usage: conformance-server.ts fetch <folder> | serve <folder> <port> <log file> [--targets] | cache-key',
  );
}

if (isMainModule(import.meta.url)) {
  await main(process.argv.slice(2), text => process.stdout.write(text));
}
