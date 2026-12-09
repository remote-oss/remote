/**
 * @fileoverview night-downloads: the night's outcomes for the pre-release plan, one artifact a call (#5058). All at
 * once, a full night's `outcomes-*` artifacts meet GitHub's secondary rate limit, and the plan job could read none.
 *
 * It reads every page of the night's artifacts and unpacks each `outcomes-*` one into its own folder below the
 * downloads folder, where prerelease-night.ts reads it. Pages that hold fewer artifacts than the night lists, a name
 * that isn't a plain outcomes name, an artifact that can't be downloaded or unpacked, and a count of outcomes folders
 * other than the listing's each fail it before the plan runs: a missing outcome must never read as a night without
 * reds. A call that GitHub answers 403 or 429 is made again after each wait of RETRY_WAITS, then fails.
 *
 *   node tools/night-downloads.ts <night> <folder>   downloads the outcomes of the run <night> into <folder>
 *
 * It reads GITHUB_REPOSITORY, GH_TOKEN, and GITHUB_API_URL (https://api.github.com without it).
 */
import {spawnSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {everyRecord} from './prerelease-night.ts';
import {githubFetch, readerOf} from './prerelease.ts';
import {isMainModule, messageOf} from './repository.ts';

/** The names an outcomes artifact may have; each is a folder's name below the downloads folder. */
export const OUTCOMES_NAME = /^outcomes-[A-Za-z0-9._-]+$/u;

/** The waits before each new call after GitHub answers 403 or 429, in milliseconds; after the last, the call fails. */
export const RETRY_WAITS: readonly number[] = [5000, 15000, 30000, 60000];

/** The statuses of a call that a rate limit held back. */
const LIMITED_STATUSES = new Set([403, 429]);

/** An artifact of the night's run. */
export interface NightArtifact {
  id: number;
  name: string;
}

/** What the downloads use: GitHub's API, an unpacker of a zip archive into a folder, a wait, and the step's log. */
export interface DownloadTools {
  call(resource: string): Promise<Response>;
  unpack(archive: string, folder: string): void;
  wait(milliseconds: number): Promise<unknown>;
  report(line: string): void;
}

/** GitHub's answer to `resource`, asked again after each wait of RETRY_WAITS while a rate limit holds it back. */
export async function limitedCall(
  tools: DownloadTools,
  resource: string,
): Promise<Response> {
  let response = await tools.call(resource);
  for (const wait of RETRY_WAITS) {
    if (!LIMITED_STATUSES.has(response.status)) {
      return response;
    }
    await response.arrayBuffer();
    tools.report(
      `night-downloads: GitHub answered ${String(response.status)} to ${resource}; again in ${String(wait / 1000)} s`,
    );
    await tools.wait(wait);
    response = await tools.call(resource);
  }
  if (LIMITED_STATUSES.has(response.status)) {
    throw new Error(
      `GitHub answered ${String(response.status)} to ${resource} ${String(RETRY_WAITS.length + 1)} times`,
    );
  }
  return response;
}

/** The `outcomes-*` artifacts of the run `night`, read from every page of its artifacts. */
export async function nightOutcomes(
  tools: DownloadTools,
  repository: string,
  night: string,
): Promise<NightArtifact[]> {
  const {records, total} = await everyRecord(
    {github: readerOf(resource => limitedCall(tools, resource))},
    `/repos/${repository}/actions/runs/${night}/artifacts`,
    'artifacts',
  );
  if (records.length !== total) {
    throw new Error(
      `the run ${night} lists ${String(total)} artifacts, but its pages held ${String(records.length)}`,
    );
  }
  const outcomes = (records as NightArtifact[]).filter(artifact =>
    artifact.name.startsWith('outcomes-'),
  );
  const strange = outcomes.filter(
    artifact => !OUTCOMES_NAME.test(artifact.name),
  );
  if (strange.length > 0) {
    throw new Error(
      `not an outcomes name: ${strange.map(artifact => JSON.stringify(artifact.name)).join(', ')}`,
    );
  }
  return outcomes;
}

/** Unpacks the zip archive `archive` into `folder` with `unzip`. */
export function unzipInto(archive: string, folder: string): void {
  const unzipped = spawnSync('unzip', ['-q', '-o', archive, '-d', folder], {
    encoding: 'utf8',
  });
  if (unzipped.status !== 0) {
    throw new Error(
      `unzip could not unpack ${path.basename(archive)}: ${messageOf(unzipped.error ?? unzipped.stderr.trim())}`,
    );
  }
}

/** The outcomes folders below `downloads` that hold a file or folder. */
function unpackedOutcomes(downloads: string): string[] {
  return readdirSync(downloads, {withFileTypes: true})
    .filter(
      entry =>
        entry.isDirectory() &&
        OUTCOMES_NAME.test(entry.name) &&
        readdirSync(path.join(downloads, entry.name)).length > 0,
    )
    .map(entry => entry.name);
}

/** Downloads `artifact` of `repository` into the folder `archives` and unpacks it into its folder below `downloads`. */
async function downloadOutcome(
  tools: DownloadTools,
  repository: string,
  artifact: NightArtifact,
  archives: string,
  downloads: string,
): Promise<void> {
  const response = await limitedCall(
    tools,
    `/repos/${repository}/actions/artifacts/${String(artifact.id)}/zip`,
  );
  if (!response.ok) {
    throw new Error(
      `GitHub answered ${String(response.status)} to its download`,
    );
  }
  const archive = path.join(archives, `${artifact.name}.zip`);
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  tools.unpack(archive, path.join(downloads, artifact.name));
}

/**
 * Downloads each `outcomes-*` artifact of the run `night` of `repository`, one call at a time, into its own folder
 * below `downloads`, and returns how many there were; it throws, naming what failed, unless each listed artifact
 * holds a folder there and no other outcomes folder does.
 */
export async function downloadNightOutcomes(
  tools: DownloadTools,
  repository: string,
  night: string,
  downloads: string,
): Promise<number> {
  const outcomes = await nightOutcomes(tools, repository, night);
  mkdirSync(downloads, {recursive: true});
  const archives = mkdtempSync(path.join(tmpdir(), 'night-downloads-'));
  try {
    for (const artifact of outcomes) {
      try {
        await downloadOutcome(tools, repository, artifact, archives, downloads);
      } catch (error) {
        throw new Error(
          `${artifact.name} was not downloaded: ${messageOf(error)}`,
          {cause: error},
        );
      }
    }
  } finally {
    rmSync(archives, {recursive: true, force: true});
  }
  const unpacked = unpackedOutcomes(downloads);
  const missing = outcomes
    .map(artifact => artifact.name)
    .filter(name => !unpacked.includes(name));
  if (missing.length > 0 || unpacked.length !== outcomes.length) {
    throw new Error(
      `the run ${night} lists ${String(outcomes.length)} outcomes, but ${downloads} holds ${String(unpacked.length)}${missing.length > 0 ? `, and none of ${missing.join(', ')}` : ''}`,
    );
  }
  tools.report(
    `night-downloads: ${String(outcomes.length)} outcomes of the run ${night} in ${downloads}`,
  );
  return outcomes.length;
}

/** The tools on a runner: GitHub's API with the token GH_TOKEN, `unzip`, a timer, and the step's log. */
export function runnerTools(
  environment: Readonly<Record<string, string | undefined>>,
): DownloadTools {
  return {
    call: githubFetch(
      environment.GITHUB_API_URL ?? 'https://api.github.com',
      String(environment.GH_TOKEN),
    ),
    unpack: unzipInto,
    wait: async milliseconds => sleep(milliseconds),
    report: line => {
      console.log(line);
    },
  };
}

if (isMainModule(import.meta.url)) {
  const [night = '', downloads = ''] = process.argv.slice(2);
  if (!/^[0-9]+$/u.test(night) || downloads === '') {
    console.error('usage: node tools/night-downloads.ts <night> <folder>');
    process.exitCode = 2;
  } else {
    try {
      await downloadNightOutcomes(
        runnerTools(process.env),
        String(process.env.GITHUB_REPOSITORY),
        night,
        downloads,
      );
    } catch (error) {
      console.error(`night-downloads: ${messageOf(error)}`);
      process.exitCode = 1;
    }
  }
}
