import {deepStrictEqual, ok} from 'node:assert';
import {spawn} from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {
  downloadNight,
  type DownloadTools,
  type NightArtifact,
  OUTCOMES_NAME,
  RETRY_WAITS,
  runnerTools,
  unzipInto,
} from './night-downloads.ts';
import {describePosixClientPaths} from './platform-scope.ts';
import {jobProblems, readNightPlan} from './prerelease-night.ts';
import {messageOf, REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

const REPOSITORY = 'remote-oss/remote';
const NIGHT = '48227518493';
const LISTING = `/repos/${REPOSITORY}/actions/runs/${NIGHT}/artifacts`;
const PROGRAM = path.join(REPOSITORY_ROOT, 'tools', 'night-downloads.ts');

/** A zip archive that holds one file, ssh.json, with `{"rows":[]}` and a line end. */
const ARCHIVE = Buffer.from(
  'UEsDBBQAAAAAAAAAiV2TQ1dZDAAAAAwAAAAIAAAAc3NoLmpzb257InJvd3MiOltdfQpQSwECFAMUAAAAAAAAAIldk0NXWQwAAAAMAAAACAAAAAAAAAAAAAAAgAEAAAAAc3NoLmpzb25QSwUGAAAAAAEAAQA2AAAAMgAAAAAA',
  'base64',
);

/** A night's plan of its parts with no part, as the plan reads it. */
const NIGHT_PLAN = {
  'acceptance-vscodium': [],
  'acceptance-vscodium-containers': [],
  'acceptance-vscodium-cli': [],
};

/** A zip archive that holds one file, night-plan.json, with NIGHT_PLAN and a line end. */
const PLAN_ARCHIVE = Buffer.from(
  'UEsDBBQAAAAAAAAAiV2hhQ1HXAAAAFwAAAAPAAAAbmlnaHQtcGxhbi5qc29ueyJhY2NlcHRhbmNlLXZzY29kaXVtIjpbXSwiYWNjZXB0YW5jZS12c2NvZGl1bS1jb250YWluZXJzIjpbXSwiYWNjZXB0YW5jZS12c2NvZGl1bS1jbGkiOltdfQpQSwECFAMUAAAAAAAAAIldoYUNR1wAAABcAAAADwAAAAAAAAAAAAAAgAEAAAAAbmlnaHQtcGxhbi5qc29uUEsFBgAAAAABAAEAPQAAAIkAAAAAAA==',
  'base64',
);

/** The route of page `page` of the night's artifacts. */
function pageRoute(page: number): string {
  return `${LISTING}?per_page=100&page=${String(page)}`;
}

/** The route of the download of the artifact `artifactId`. */
function archiveRoute(artifactId: number): string {
  return `/repos/${REPOSITORY}/actions/artifacts/${String(artifactId)}/zip`;
}

/** Artifacts named `names`, with the ids 1, 2, and on. */
function artifactsNamed(...names: string[]): NightArtifact[] {
  return names.map((name, index) => ({id: index + 1, name}));
}

/** Each file below `folder`, as its path relative to `folder` and its content. */
function contentsBelow(folder: string): string[] {
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return `${path.relative(folder, file)}: ${readFileSync(file, 'utf8')}`;
    })
    .sort();
}

/** How a fake night lists, answers and unpacks, where it differs from a plain night. */
interface NightOptions {
  total?: number;
  statuses?: Record<string, number[]>;
  bodies?: Record<string, string>;
  unpack?: (archive: string, folder: string) => void;
}

/**
 * A night as the downloads see it: `artifacts` listed 100 a page under the total `total`, each artifact's download
 * its text in `bodies` or else its name, and first, for a route in `statuses`, an answer with each of its statuses in
 * turn. Each archive is unpacked into the file `<folder's name>.json` of its folder, unless `unpack` unpacks it.
 */
class FakeNight implements DownloadTools {
  readonly calls: string[] = [];
  readonly waits: number[] = [];
  readonly lines: string[] = [];
  mostAtOnce = 0;
  private running = 0;
  private readonly artifacts: NightArtifact[];
  private readonly options: NightOptions;

  constructor(artifacts: NightArtifact[], options: NightOptions = {}) {
    this.artifacts = artifacts;
    this.options = options;
  }

  async call(resource: string): Promise<Response> {
    this.calls.push(resource);
    this.running += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.running);
    await new Promise(resolve => setImmediate(resolve));
    this.running -= 1;
    const status = this.options.statuses?.[resource]?.shift();
    if (status !== undefined) {
      return new Response('held back', {status});
    }
    const page = /\?per_page=100&page=(\d+)$/u.exec(resource);
    if (page !== null) {
      const first = (Number(page[1]) - 1) * 100;
      return Response.json({
        total_count: this.options.total ?? this.artifacts.length,
        artifacts: this.artifacts.slice(first, first + 100),
      });
    }
    const name = String(
      this.artifacts.find(artifact => resource === archiveRoute(artifact.id))
        ?.name,
    );
    return new Response(this.options.bodies?.[name] ?? name);
  }

  unpack(archive: string, folder: string): void {
    if (this.options.unpack !== undefined) {
      this.options.unpack(archive, folder);
      return;
    }
    mkdirSync(folder, {recursive: true});
    copyFileSync(archive, path.join(folder, `${path.basename(folder)}.json`));
  }

  wait(milliseconds: number): Promise<void> {
    this.waits.push(milliseconds);
    return Promise.resolve();
  }

  report(line: string): void {
    this.lines.push(line);
  }
}

/** Runs the program with `programArguments` and `environment` over the test's own, and gives how it ended. */
function runProgram(
  programArguments: string[],
  environment: Record<string, string>,
): Promise<{status: number | null; stdout: string; stderr: string}> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [PROGRAM, ...programArguments], {
      env: {...process.env, ...environment},
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', status => {
      resolve({status, stdout, stderr});
    });
  });
}

describe('night-downloads (#5058)', () => {
  let workspace: TemporaryWorkspace;
  let downloads: string;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('night-downloads');
    downloads = path.join(workspace.root, 'night');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('downloads the plan and each outcomes artifact of every page into its own folder, one call at a time, and nothing else of the night', async () => {
    const names = [...Array(101).keys()].map(
      index => `outcomes-acceptance-vscodium-${String(index)}`,
    );
    const artifacts = artifactsNamed(
      'night-plan',
      'night-plan-earlier',
      ...names,
    );
    const night = new FakeNight(artifacts);
    await downloadNight(night, REPOSITORY, NIGHT, downloads);
    deepStrictEqual(
      [night.calls, night.mostAtOnce, contentsBelow(downloads), night.lines],
      [
        [
          pageRoute(1),
          pageRoute(2),
          archiveRoute(1),
          ...artifacts.slice(2).map(artifact => archiveRoute(artifact.id)),
        ],
        1,
        [
          `${path.join('night-plan', 'night-plan.json')}: night-plan`,
          ...names.map(name => `${path.join(name, `${name}.json`)}: ${name}`),
        ].sort(),
        [
          `night-downloads: the plan of its parts and 101 outcomes of the run ${NIGHT} in ${downloads}`,
        ],
      ],
    );
  });

  it('a night that kept its plan and no outcomes downloads the plan alone, and passes', async () => {
    const night = new FakeNight(artifactsNamed('night-plan'));
    await downloadNight(night, REPOSITORY, NIGHT, downloads);
    deepStrictEqual(
      [night.calls, readdirSync(downloads), night.lines],
      [
        [pageRoute(1), archiveRoute(1)],
        ['night-plan'],
        [
          `night-downloads: the plan of its parts and 0 outcomes of the run ${NIGHT} in ${downloads}`,
        ],
      ],
    );
  });

  it("the night's plan lands where the plan reads it, and a night that lists none gets none, which the plan refuses", async () => {
    const planned = new FakeNight(
      artifactsNamed('night-plan', 'outcomes-a-0'),
      {
        bodies: {'night-plan': JSON.stringify(NIGHT_PLAN)},
      },
    );
    await downloadNight(planned, REPOSITORY, NIGHT, downloads);
    const unplanned = new FakeNight(artifactsNamed('outcomes-a-0'));
    const bare = path.join(workspace.root, 'bare');
    await downloadNight(unplanned, REPOSITORY, NIGHT, bare);
    deepStrictEqual(
      [
        readNightPlan(downloads),
        jobProblems([], '', readNightPlan(downloads), downloads),
        readNightPlan(bare),
        jobProblems([], '', readNightPlan(bare), bare),
        unplanned.lines,
      ],
      [
        NIGHT_PLAN,
        [],
        undefined,
        ['the night left no plan of its parts (night-plan)'],
        [
          `night-downloads: no plan of its parts and 1 outcomes of the run ${NIGHT} in ${bare}`,
        ],
      ],
    );
  });

  it('pages that hold fewer artifacts than the night lists fail it, before any download', async () => {
    const night = new FakeNight(
      artifactsNamed('outcomes-a-0', 'outcomes-a-1', 'night-plan'),
      {total: 5},
    );
    deepStrictEqual(
      [
        await downloadNight(night, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        night.calls,
        existsSync(downloads),
      ],
      [
        `the run ${NIGHT} lists 5 artifacts, but its pages held 3`,
        [pageRoute(1), pageRoute(2)],
        false,
      ],
    );
  });

  it('an outcomes name is letters, digits, dots, underscores and hyphens after outcomes-, and nothing else', () => {
    deepStrictEqual(
      [
        'outcomes-acceptance-vscodium-containers-31',
        'outcomes-a.b_c-0',
        'outcomes-',
        'outcomes-a b',
        'outcomes-a/b',
        'outcomes-a\\b',
        'Outcomes-a-0',
        'outcomes-a-0\n',
      ].map(name => OUTCOMES_NAME.test(name)),
      [true, true, false, false, false, false, false, false],
    );
  });

  it('a name that is not an outcomes name fails it, naming each, before any download', async () => {
    const night = new FakeNight(
      artifactsNamed(
        'outcomes-fine-0',
        'outcomes-',
        'outcomes-a b',
        'outcomes-../up',
      ),
    );
    deepStrictEqual(
      [
        await downloadNight(night, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        night.calls,
        existsSync(downloads),
      ],
      [
        'not an outcomes name: "outcomes-", "outcomes-a b", "outcomes-../up"',
        [pageRoute(1)],
        false,
      ],
    );
  });

  it('a call GitHub answers 403 or 429 is made again after each wait, for the listing and the downloads alike', async () => {
    const night = new FakeNight(artifactsNamed('outcomes-a-0'), {
      statuses: {[pageRoute(1)]: [403], [archiveRoute(1)]: [429, 403]},
    });
    await downloadNight(night, REPOSITORY, NIGHT, downloads);
    deepStrictEqual(
      [night.waits, night.lines.slice(0, -1), contentsBelow(downloads)],
      [
        [5000, 5000, 15000],
        [
          `night-downloads: GitHub answered 403 to ${pageRoute(1)}; again in 5 s`,
          `night-downloads: GitHub answered 429 to ${archiveRoute(1)}; again in 5 s`,
          `night-downloads: GitHub answered 403 to ${archiveRoute(1)}; again in 15 s`,
        ],
        [`${path.join('outcomes-a-0', 'outcomes-a-0.json')}: outcomes-a-0`],
      ],
    );
  });

  it('a rate limit that outlasts every wait fails it, naming the artifact or the page, and nothing is downloaded after', async () => {
    const night = new FakeNight(
      artifactsNamed('outcomes-a-0', 'outcomes-a-1', 'outcomes-a-2'),
      {
        statuses: {
          [archiveRoute(1)]: [403, 403, 403, 403],
          [archiveRoute(2)]: [403, 403, 403, 403, 403],
        },
      },
    );
    const failed = await downloadNight(
      night,
      REPOSITORY,
      NIGHT,
      downloads,
    ).then(String, messageOf);
    const kept = contentsBelow(downloads);
    const listing = new FakeNight([], {
      statuses: {[pageRoute(1)]: [429, 429, 429, 429, 429]},
    });
    deepStrictEqual(
      [
        failed,
        kept,
        night.waits,
        night.calls.at(-1),
        await downloadNight(listing, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        listing.waits,
      ],
      [
        `outcomes-a-1 was not downloaded: GitHub answered 403 to ${archiveRoute(2)} 5 times`,
        [`${path.join('outcomes-a-0', 'outcomes-a-0.json')}: outcomes-a-0`],
        [...RETRY_WAITS, ...RETRY_WAITS],
        archiveRoute(2),
        `GitHub answered 429 to ${pageRoute(1)} 5 times`,
        RETRY_WAITS,
      ],
    );
  });

  it("another answer fails it at once, naming the artifact or the listing's page", async () => {
    const night = new FakeNight(artifactsNamed('outcomes-a-0'), {
      statuses: {[archiveRoute(1)]: [404]},
    });
    const listing = new FakeNight([], {statuses: {[pageRoute(1)]: [500]}});
    deepStrictEqual(
      [
        await downloadNight(night, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        await downloadNight(listing, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        night.waits,
        listing.waits,
      ],
      [
        'outcomes-a-0 was not downloaded: GitHub answered 404 to its download',
        `GitHub answered 500 to ${pageRoute(1)}`,
        [],
        [],
      ],
    );
  });

  it("an archive that can't be unpacked fails it, naming the artifact", async () => {
    const night = new FakeNight(artifactsNamed('outcomes-a-0'), {
      unpack: () => {
        throw new Error('not a zip archive');
      },
    });
    deepStrictEqual(
      await downloadNight(night, REPOSITORY, NIGHT, downloads).then(
        String,
        messageOf,
      ),
      'outcomes-a-0 was not downloaded: not a zip archive',
    );
  });

  it("the folders fail it when a listed artifact, the plan's among them, left an empty one, or an unlisted plan or outcomes folder is there, and no other entry counts", async () => {
    const empty = new FakeNight(artifactsNamed('night-plan', 'outcomes-a-1'), {
      unpack: (archive, folder) => {
        mkdirSync(folder, {recursive: true});
      },
    });
    workspace.write('stray/outcomes-old-0/outcome.txt', 'from an earlier run');
    workspace.write('stray/outcomes-note', 'a file, not a folder');
    workspace.write('stray/night-plan/night-plan.json', {});
    const stray = path.join(workspace.root, 'stray');
    deepStrictEqual(
      [
        await downloadNight(empty, REPOSITORY, NIGHT, downloads).then(
          String,
          messageOf,
        ),
        await downloadNight(
          new FakeNight(artifactsNamed('outcomes-a-0')),
          REPOSITORY,
          NIGHT,
          stray,
        ).then(String, messageOf),
      ],
      [
        `the run ${NIGHT} lists 2 to download, but ${downloads} holds 0; none of night-plan, outcomes-a-1`,
        `the run ${NIGHT} lists 1 to download, but ${stray} holds 3; not listed: night-plan, outcomes-old-0`,
      ],
    );
  });

  describePosixClientPaths("the runner's unzip", () => {
    it('unzip unpacks an archive into its folder, and an archive it cannot unpack or a missing unzip is named', async () => {
      const good = path.join(workspace.root, 'good.zip');
      const broken = path.join(workspace.root, 'broken.zip');
      writeFileSync(good, ARCHIVE);
      writeFileSync(broken, 'not a zip archive');
      mkdirSync(downloads);
      /** Unpacks `archive` into `folder` below the downloads, and gives `unpacked` or why not. */
      function unzipped(archive: string, folder: string): Promise<string> {
        return Promise.resolve()
          .then(() => {
            unzipInto(archive, path.join(downloads, folder));
          })
          .then(() => 'unpacked', messageOf);
      }
      const unpacked = await unzipped(good, 'outcomes-a-0');
      const refused = await unzipped(broken, 'outcomes-a-1');
      const searchPath = process.env.PATH;
      process.env.PATH = '';
      const missing = await unzipped(good, 'outcomes-a-2');
      process.env.PATH = searchPath;
      deepStrictEqual(
        [
          unpacked,
          contentsBelow(downloads),
          refused.startsWith('unzip could not unpack broken.zip: '),
          missing,
        ],
        [
          'unpacked',
          [`${path.join('outcomes-a-0', 'ssh.json')}: {"rows":[]}\n`],
          true,
          'unzip could not unpack good.zip: spawnSync unzip ENOENT',
        ],
      );
    });
  });

  it("a runner's tools wait as long as they are asked to", async () => {
    const started = performance.now();
    await runnerTools({}).wait(20);
    ok(performance.now() - started >= 19);
  });

  describePosixClientPaths('the program', () => {
    let server: Server;
    let base: string;
    let archiveStatus = 200;
    const authorizations = new Set<string>();

    before(async () => {
      server = createServer((request, response) => {
        authorizations.add(String(request.headers.authorization));
        if (String(request.url).startsWith('/repos/o/r/actions/runs/7/')) {
          response.writeHead(200, {'content-type': 'application/json'});
          response.end(
            JSON.stringify({
              total_count: 2,
              artifacts: [
                {id: 8, name: 'night-plan'},
                {id: 9, name: 'outcomes-a-0'},
              ],
            }),
          );
          return;
        }
        response.writeHead(archiveStatus);
        response.end(
          String(request.url).endsWith('/artifacts/8/zip')
            ? PLAN_ARCHIVE
            : ARCHIVE,
        );
      });
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    });

    after(async () => {
      await new Promise(resolve => server.close(resolve));
    });

    it('downloads the night given into the folder given, with the token, and ends 0', async () => {
      const ended = await runProgram(['7', downloads], {
        GITHUB_API_URL: base,
        GH_TOKEN: 'stand-in-token',
        GITHUB_REPOSITORY: 'o/r',
      });
      deepStrictEqual(
        [
          ended,
          contentsBelow(downloads),
          readNightPlan(downloads),
          [...authorizations],
        ],
        [
          {
            status: 0,
            stdout: `night-downloads: the plan of its parts and 1 outcomes of the run 7 in ${downloads}\n`,
            stderr: '',
          },
          [
            `${path.join('night-plan', 'night-plan.json')}: ${JSON.stringify(NIGHT_PLAN)}\n`,
            `${path.join('outcomes-a-0', 'ssh.json')}: {"rows":[]}\n`,
          ],
          NIGHT_PLAN,
          ['Bearer stand-in-token'],
        ],
      );
    });

    it('names a download that failed and ends 1, and without a night or a folder gives its usage and ends 2', async () => {
      archiveStatus = 404;
      const failed = await runProgram(['7', downloads], {
        GITHUB_API_URL: base,
        GH_TOKEN: 'stand-in-token',
        GITHUB_REPOSITORY: 'o/r',
      });
      const usages = await Promise.all(
        [[], ['7'], ['seven', downloads]].map(async programArguments =>
          runProgram(programArguments, {}),
        ),
      );
      const usage = {
        status: 2,
        stdout: '',
        stderr: 'usage: node tools/night-downloads.ts <night> <folder>\n',
      };
      deepStrictEqual(
        [failed, usages],
        [
          {
            status: 1,
            stdout: '',
            stderr:
              'night-downloads: night-plan was not downloaded: GitHub answered 404 to its download\n',
          },
          [usage, usage, usage],
        ],
      );
    });
  });
});
