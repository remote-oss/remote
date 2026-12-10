/**
 * @fileoverview night-downloads: the night's plan and outcomes for the pre-release plan, one artifact a call (#5058).
 * All at once, a full night's `outcomes-*` artifacts meet GitHub's secondary rate limit; and download-artifact unpacks
 * a lone artifact into the folder it is given, not into a folder of its own, where the plan reads the night's plan.
 *
 * It reads every page of the night's artifacts and unpacks the `night-plan` artifact, when the night lists it, and each
 * `outcomes-*` one into its own folder below the downloads folder, where prerelease-night.ts reads them. Pages that
 * hold fewer artifacts than the night lists, an outcomes name that isn't plain, an artifact that can't be downloaded or
 * unpacked, and folders other than the listing's each fail it before the plan runs: a missing outcome must never read
 * as a night without reds. A night that lists no plan gets none, and the plan refuses it. A call that GitHub answers
 * 403 or 429 is made again after each wait of RETRY_WAITS, then fails.
 *
 *   node tools/night-downloads.ts <night> <folder>   downloads the plan and outcomes of the run <night> into <folder>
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
import {everyRecord, NIGHT_PLAN_ARTIFACT} from './prerelease-night.ts';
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

/** The `night-plan` artifact of the run `night`, when it lists one, then its `outcomes-*` artifacts, from every page. */
export async function nightArtifacts(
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
  const artifacts = records as NightArtifact[];
  const outcomes = artifacts.filter(artifact =>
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
  return [
    ...artifacts.filter(artifact => artifact.name === NIGHT_PLAN_ARTIFACT),
    ...outcomes,
  ];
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

/** The plan's and the outcomes' folders below `downloads` that hold a file or folder. */
function unpackedDownloads(downloads: string): string[] {
  return readdirSync(downloads, {withFileTypes: true})
    .filter(
      entry =>
        entry.isDirectory() &&
        (entry.name === NIGHT_PLAN_ARTIFACT ||
          OUTCOMES_NAME.test(entry.name)) &&
        readdirSync(path.join(downloads, entry.name)).length > 0,
    )
    .map(entry => entry.name)
    .sort();
}

/** Downloads `artifact` of `repository` into the folder `archives` and unpacks it into its folder below `downloads`. */
async function downloadArtifact(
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
 * Downloads the `night-plan` artifact and each `outcomes-*` artifact the run `night` of `repository` lists, one call at
 * a time, each into its own folder below `downloads`; it throws, naming what failed, unless each listed artifact holds
 * a folder there and no other plan or outcomes folder does.
 */
export async function downloadNight(
  tools: DownloadTools,
  repository: string,
  night: string,
  downloads: string,
): Promise<void> {
  const artifacts = await nightArtifacts(tools, repository, night);
  mkdirSync(downloads, {recursive: true});
  const archives = mkdtempSync(path.join(tmpdir(), 'night-downloads-'));
  try {
    for (const artifact of artifacts) {
      try {
        await downloadArtifact(
          tools,
          repository,
          artifact,
          archives,
          downloads,
        );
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
  const listed = artifacts.map(artifact => artifact.name);
  const held = unpackedDownloads(downloads);
  const missing = listed.filter(name => !held.includes(name));
  const unlisted = held.filter(name => !listed.includes(name));
  if (missing.length > 0 || unlisted.length > 0) {
    throw new Error(
      [
        `the run ${night} lists ${String(listed.length)} to download, but ${downloads} holds ${String(held.length)}`,
        ...(missing.length > 0 ? [`none of ${missing.join(', ')}`] : []),
        ...(unlisted.length > 0 ? [`not listed: ${unlisted.join(', ')}`] : []),
      ].join('; '),
    );
  }
  const plan = listed.includes(NIGHT_PLAN_ARTIFACT);
  tools.report(
    `night-downloads: ${plan ? 'the plan of its parts' : 'no plan of its parts'} and ${String(listed.length - Number(plan))} outcomes of the run ${night} in ${downloads}`,
  );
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
      await downloadNight(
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
