/**
 * @fileoverview fetch-cli-archives: puts the pinned CLI archives a run needs into the run's download cache, in a CI step
 * of its own, so that the acceptance step after it runs without the token that reads the CLI archives' repository; and
 * marks each part of a VSCodium run with what its launches need, from their definitions: CI runs a part that needs the
 * CLI archives in a job that never takes the organisation's pool, picks the job of every other part, and runs or skips
 * the steps of each part's job, by those marks alone.
 *
 *   node tools/fetch-cli-archives.ts --launches <entries>   fetch them when one of the launches the entries choose
 *                                                           starts the CLI-source editor, else nothing
 *   node tools/fetch-cli-archives.ts --mark-parts           read the parts' JSON on stdin and print it with each part's
 *                                                           `cliArchives` and the marks of LaunchNeeds
 *   node tools/fetch-cli-archives.ts --server-cli           fetch the CLI archive of the SSH host's platform and print
 *                                                           `REMOTE_OSS_CLI_ARCHIVE=<path>`, the variable the server
 *                                                           acceptance rows take their archive from
 *
 * The entries are the acceptance run's (`all`, `none`, labels, `@<group>`, `<label>:<file>+…`). The archives are
 * fetched with REMOTE_OSS_CLI_ARCHIVES_TOKEN, checked against their pins and written where the run's download host
 * looks first, so the run finds them there and never asks for the token. With HARNESS_CLI_ARCHIVES_DIR naming a
 * read-only folder, they are copied from it instead and checked there, with no token and no download.
 */

import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  type Sleeper,
  chosenLaunches,
  privateAssetDownload,
  runArgumentsOf,
  startsPinnedCliEditor,
} from './acceptance.ts';
import {
  CLI_ARCHIVES,
  type PinnedCliArchive,
  cliArchiveOf,
  cliArchivesFolderOf,
  servedPlatforms,
} from './acceptance-downloads.ts';
import {
  type Launch,
  type LaunchNeeds,
  launchesOf,
  launchNeeds,
} from './acceptance-launches.ts';
import {hostBaseOf} from './host-variants.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** What the fetch reads and writes, which a test replaces. */
export interface FetchDependencies {
  download: (address: string, token: string | undefined) => Promise<Uint8Array>;
  writeFile: (file: string, bytes: Uint8Array) => void;
  architecture: string;
  pins: Readonly<Record<string, PinnedCliArchive>>;
  /** The run's download cache, `<root>/.vscode-test/downloads` when undefined. */
  cacheFolder?: string;
  /** The read-only folder the pinned archives are copied from, with no download, `cliArchivesFolderOf`'s. */
  archivesFolder?: string | undefined;
}

/** A part of a VSCodium run, as CI's matrix takes it. */
export interface MatrixPart {
  name: string;
  launches: string;
  minutes: number;
}

const REAL_DEPENDENCIES: FetchDependencies = {
  download: (address, token) => privateAssetDownload(address, token),
  writeFile: writeFileSync,
  architecture: process.arch,
  pins: CLI_ARCHIVES,
};

/** The launches the `--launches` arguments choose. Throws when the arguments choose nothing known. */
function launchesChosenBy(
  root: string,
  commandArguments: readonly string[],
): Launch[] {
  const parsed = runArgumentsOf(['--editor', 'vscodium', ...commandArguments]);
  if (parsed === undefined) {
    throw new Error(
      'usage: node tools/fetch-cli-archives.ts --launches <entries> | --mark-parts | --server-cli',
    );
  }
  const chosen = chosenLaunches(launchesOf(root), parsed.launches);
  if (typeof chosen === 'string') {
    throw new Error(chosen);
  }
  return chosen;
}

/** A part with what its launches need: a mark is true when one of them needs it. */
export type MarkedPart = MatrixPart &
  LaunchNeeds & {
    /** One of its launches starts the CLI-source editor, so it needs the CLI archives. */
    cliArchives: boolean;
  };

/** The parts, each marked with what its launches need. Throws on a part whose launches name nothing known. */
export function partsMarked(
  root: string,
  parts: readonly MatrixPart[],
): MarkedPart[] {
  return parts.map(part => {
    const chosen = launchesChosenBy(root, ['--launches', part.launches]);
    const needs = chosen.map(launchNeeds);
    return {
      ...part,
      cliArchives: chosen.some(startsPinnedCliEditor),
      needsDocker: needs.some(need => need.needsDocker),
      pinnedExtensions: needs.some(need => need.pinnedExtensions),
      podman: needs.some(need => need.podman),
      pinnedSshClient: needs.some(need => need.pinnedSshClient),
    };
  });
}

/**
 * Fetches the pinned CLI archives of this machine's served platforms into `root`'s download cache when one of the
 * launches `commandArguments` choose starts the CLI-source editor, and gives the lines to print. An archive already
 * there with its pinned bytes is kept. Throws when the arguments choose nothing known, or a fetch fails.
 */
export async function fetchCliArchives(
  root: string,
  commandArguments: readonly string[],
  token: string | undefined,
  dependencies: FetchDependencies = REAL_DEPENDENCIES,
): Promise<string[]> {
  if (!launchesChosenBy(root, commandArguments).some(startsPinnedCliEditor)) {
    return [
      'no chosen launch starts the CLI-source editor, so no CLI archive is fetched',
    ];
  }
  const cacheFolder =
    dependencies.cacheFolder ?? path.join(root, '.vscode-test', 'downloads');
  const lines: string[] = [];
  for (const platform of servedPlatforms(dependencies.architecture)) {
    const file = await cliArchiveOf(
      cacheFolder,
      platform,
      address => dependencies.download(address, token),
      dependencies.writeFile,
      dependencies.pins,
      dependencies.archivesFolder,
    );
    lines.push(
      file === undefined
        ? `${platform}: no CLI archive is pinned`
        : `${platform}: ${path.basename(file)} matches its pin`,
    );
  }
  return lines;
}

/**
 * The download of the `--server-cli` mode: its failed tries are reported on stderr, so that stdout holds the one line
 * the mode prints, for a shell's `export "$(…)"` and a workflow's `>> "$GITHUB_ENV"`.
 */
export function serverCliDownload(
  fetcher: typeof fetch = fetch,
  pause?: Sleeper,
): FetchDependencies['download'] {
  return (address, token) =>
    privateAssetDownload(address, token, fetcher, pause, line => {
      console.error(line);
    });
}

/**
 * The line `REMOTE_OSS_CLI_ARCHIVE=<absolute path>` for the CLI archive of the SSH host's platform, `<libc>-<arch>`:
 * `alpine` on the Alpine base (the default) and `linux` on every glibc base, and the machine's architecture. The
 * archive is fetched into the run's download cache as `fetchCliArchives` does, or copied from `archivesFolder`. Throws
 * when no archive is pinned for the platform, or a fetch fails.
 */
export async function serverCliArchive(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  token: string | undefined,
  dependencies: FetchDependencies = REAL_DEPENDENCIES,
): Promise<string> {
  const platform = `${hostBaseOf(environment) === 'alpine' ? 'alpine' : 'linux'}-${dependencies.architecture}`;
  const file = await cliArchiveOf(
    dependencies.cacheFolder ?? path.join(root, '.vscode-test', 'downloads'),
    platform,
    address => dependencies.download(address, token),
    dependencies.writeFile,
    dependencies.pins,
    dependencies.archivesFolder,
  );
  if (file === undefined) {
    throw new Error(`no CLI archive is pinned for ${platform}`);
  }
  return `REMOTE_OSS_CLI_ARCHIVE=${path.resolve(file)}`;
}

if (isMainModule(import.meta.url)) {
  try {
    if (process.argv[2] === '--mark-parts') {
      const parts = JSON.parse(readFileSync(0, 'utf8')) as MatrixPart[];
      console.log(JSON.stringify(partsMarked(REPOSITORY_ROOT, parts)));
    } else if (process.argv[2] === '--server-cli') {
      console.log(
        await serverCliArchive(
          REPOSITORY_ROOT,
          process.env,
          process.env.REMOTE_OSS_CLI_ARCHIVES_TOKEN,
          {
            ...REAL_DEPENDENCIES,
            download: serverCliDownload(),
            archivesFolder: cliArchivesFolderOf(process.env),
          },
        ),
      );
    } else {
      const lines = await fetchCliArchives(
        REPOSITORY_ROOT,
        process.argv.slice(2),
        process.env.REMOTE_OSS_CLI_ARCHIVES_TOKEN,
        {
          ...REAL_DEPENDENCIES,
          archivesFolder: cliArchivesFolderOf(process.env),
        },
      );
      for (const line of lines) {
        console.log(`fetch-cli-archives: ${line}`);
      }
    }
  } catch (caught) {
    console.error(
      `fetch-cli-archives: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
    process.exitCode = 1;
  }
}
