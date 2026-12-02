import {deepStrictEqual, strictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {copyFileSync, readFileSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {
  compareVersions,
  datePatch,
  defaultReaders,
  earlierPublishes,
  gateProblem,
  githubReader,
  isDatePatch,
  newestRelease,
  openVsxReader,
  packPlanned,
  parseVersion,
  planOf,
  type PlanContext,
  type PlanReaders,
  prereleaseChangelog,
  prereleaseVersion,
  releaseTagsOf,
  runCommand,
  versionProblems,
} from './prerelease.ts';
import {sha256Of, vsixChannelFacts} from './prerelease-vsix.ts';
import {packageExtensions} from './package-extensions.ts';
import {writeCodelessPack} from './prerelease-fixture.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** The pinned commit of the tests' runs, and an earlier one. */
const COMMIT = 'c'.repeat(40);
const EARLIER = 'e'.repeat(40);

/** The start of the tests' runs: 2026-12-03, 06:20 UTC. */
const START = new Date('2026-12-03T06:20:00Z');

/** The routes of the fake GitHub: ci.yml's and prerelease.yml's runs, by a pattern of the resource. */
const CI_RUNS = 'workflows/ci\\.yml/runs';
const PRERELEASE_RUNS = 'workflows/prerelease\\.yml/runs';

/** A `git ls-remote --tags` listing: annotated and lightweight tags, a package whose name prefixes another's. */
const LISTING = [
  `${'1'.repeat(40)}\trefs/tags/remote-ssh-v0.1.0`,
  `${'2'.repeat(40)}\trefs/tags/remote-ssh-v0.1.0^{}`,
  `${'3'.repeat(40)}\trefs/tags/remote-ssh-edit-v0.1.1`,
  `${'4'.repeat(40)}\trefs/tags/remote-explorer-v0.1.0`,
  `${'5'.repeat(40)}\trefs/tags/remote-explorer-v0.1.1`,
  `${'6'.repeat(40)}\trefs/tags/remote-ssh-v0.1.0-rc.1`,
  `${'7'.repeat(40)}\trefs/tags/elsewhere`,
  '',
].join('\n');

/** The message `work` throws, or `no error`. */
function thrownOf(work: () => unknown): string {
  try {
    work();
    return 'no error';
  } catch (error) {
    return (error as Error).message;
  }
}

/** The message `work` rejects with, or `no error`. */
async function rejectedOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return 'no error';
  } catch (error) {
    return (error as Error).message;
  }
}

describe('prerelease (ADR-0017)', () => {
  describe('the version', () => {
    it('reads plain versions only, and orders them by major, minor and patch', () => {
      const ordered = ['1.0.0', '0.3.2026120306', '0.3.2026120305', '0.2.0']
        .map(text => parseVersion(text))
        .map(version => version ?? {major: 0, minor: 0, patch: 0});
      deepStrictEqual(
        [
          ['0.3.2026120306', '0.1', '0.2.0-rc.1', 'v1.0.0'].map(parseVersion),
          ordered
            .slice(1)
            .map((version, index) =>
              Math.sign(compareVersions(version, ordered[index] ?? version)),
            ),
        ],
        [
          [
            {major: 0, minor: 3, patch: 2026120306},
            undefined,
            undefined,
            undefined,
          ],
          [-1, -1, -1],
        ],
      );
    });

    it("the patch is the start's UTC date and hour, and only a real date and hour passes as one", () => {
      deepStrictEqual(
        [
          datePatch(START),
          datePatch(new Date('2027-01-01T23:59:59Z')),
          ...[
            '2026120306',
            '2028022900',
            '2026022906',
            '2026120324',
            '2026130106',
            '202612030',
            '2026-12-03',
          ].map(isDatePatch),
        ],
        [
          '2026120306',
          '2027010123',
          true,
          true,
          false,
          false,
          false,
          false,
          false,
        ],
      );
    });

    it("takes the smallest odd minor above the newest release's and the manifest's, the manifest's major, and the date and hour", () => {
      deepStrictEqual(
        [
          prereleaseVersion('0.1.0', ['0.1.0'], START),
          prereleaseVersion('0.1.1', ['0.1.0', '0.1.1'], START),
          prereleaseVersion('0.1.0', [], START),
          prereleaseVersion('0.2.0', ['0.1.0'], START),
          prereleaseVersion('0.4.0', ['0.1.0', '0.2.0', '0.4.0'], START),
          prereleaseVersion('0.2.0', ['0.4.0'], START),
          prereleaseVersion('1.0.0', ['0.5.0'], START),
        ],
        [
          '0.3.2026120306',
          '0.3.2026120306',
          '0.3.2026120306',
          '0.3.2026120306',
          '0.5.2026120306',
          '0.5.2026120306',
          '1.1.2026120306',
        ],
      );
    });

    it("refuses a manifest or release version that isn't plain, and a release above the manifest's major", () => {
      deepStrictEqual(
        [
          thrownOf(() => prereleaseVersion('0.1', [], START)),
          thrownOf(() => prereleaseVersion('0.1.0', ['0.1.0-rc.1'], START)),
          thrownOf(() => prereleaseVersion('0.4.0', ['1.0.0'], START)),
        ],
        [
          "the manifest's version 0.1 is not major.minor.patch",
          'the release version 0.1.0-rc.1 is not major.minor.patch',
          "the release 1.0.0 has a higher major than the manifest's 0.4.0",
        ],
      );
    });
  });

  describe('the version guards', () => {
    it('passes an odd minor with a date-hour patch above every published version', () => {
      deepStrictEqual(
        versionProblems('0.3.2026120306', ['0.1.0', '0.3.2026120206']),
        [],
      );
    });

    it('refuses an even minor, a patch of no date and hour, and a version at or below a published one', () => {
      deepStrictEqual(
        [
          versionProblems('0.2.2026120306', []),
          versionProblems('0.3.7', []),
          versionProblems('0.3.2026120306', [
            '0.3.2026120306',
            '0.5.2026010100',
          ]),
          versionProblems('0.3.0-pre', []),
          versionProblems('0.3.2026120306', ['0.1.0-beta']),
        ],
        [
          ['0.2.2026120306 has an even minor, which only releases take'],
          ["0.3.7's patch 7 is not a UTC date and hour (YYYYMMDDHH)"],
          [
            '0.3.2026120306 is not above 0.3.2026120306, which Open VSX holds',
            '0.3.2026120306 is not above 0.5.2026010100, which Open VSX holds',
          ],
          ['0.3.0-pre is not major.minor.patch'],
          [
            "Open VSX holds 0.1.0-beta, which is not major.minor.patch, so 0.3.2026120306 can't be placed above it",
          ],
        ],
      );
    });
  });

  describe('the release tags', () => {
    it("reads each package's own release tags, with the commit an annotated tag names", () => {
      deepStrictEqual(
        [
          releaseTagsOf(LISTING, 'remote-ssh'),
          releaseTagsOf(LISTING, 'remote-ssh-edit'),
          releaseTagsOf(LISTING, 'remote-containers'),
        ],
        [
          [{version: '0.1.0', commit: '2'.repeat(40)}],
          [{version: '0.1.1', commit: '3'.repeat(40)}],
          [],
        ],
      );
    });

    it('the newest release is the highest version, and there is none without tags', () => {
      deepStrictEqual(
        [
          newestRelease(releaseTagsOf(LISTING, 'remote-explorer')),
          newestRelease([
            {version: '0.2.0', commit: EARLIER},
            {version: '0.10.0', commit: COMMIT},
            {version: 'x', commit: EARLIER},
          ]),
          newestRelease([]),
        ],
        [
          {version: '0.1.1', commit: '5'.repeat(40)},
          {version: '0.10.0', commit: COMMIT},
          undefined,
        ],
      );
    });
  });

  describe('the CHANGELOG', () => {
    const RELEASED =
      "# Changelog\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n";

    it('names the ## Next release section after the pre-release and its commit', () => {
      strictEqual(
        prereleaseChangelog(
          `# Changelog\n\n## Next release\n\nA fix.\n\n${RELEASED.slice(13)}`,
          '0.3.2026120306',
          COMMIT,
        ),
        `# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\nA fix.\n\n${RELEASED.slice(13)}`,
      );
    });

    it('right after a release, puts the heading above the release with "No changes since" at the release commit only', () => {
      deepStrictEqual(
        [
          prereleaseChangelog(RELEASED, '0.3.2026120306', COMMIT, {
            version: '0.2.0',
            commit: COMMIT,
          }),
          prereleaseChangelog(RELEASED, '0.3.2026120306', COMMIT, {
            version: '0.2.0',
            commit: EARLIER,
          }),
          prereleaseChangelog('# Changelog\n', '0.3.2026120306', COMMIT),
        ],
        [
          "# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\nNo changes since 0.2.0.\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n",
          "# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n",
          '# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n',
        ],
      );
    });
  });

  describe('the plan', () => {
    let workspace: TemporaryWorkspace;
    let requests: string[];
    let routes: Map<string, unknown>;
    let published: Record<string, string[] | Error>;

    /** Readers that answer from `routes` and `published`, recording each GitHub request. */
    const readers: PlanReaders = {
      github: async resource => {
        requests.push(resource);
        for (const [pattern, answer] of routes) {
          if (new RegExp(pattern).test(resource)) {
            return Promise.resolve(answer);
          }
        }
        return Promise.reject(new Error(`no route for ${resource}`));
      },
      openVsxVersions: async (namespace, name) => {
        const versions = published[`${namespace}.${name}`] ?? [];
        return versions instanceof Error
          ? Promise.reject(versions)
          : Promise.resolve(versions);
      },
      releaseTags: () => LISTING,
    };

    /** The context of a scheduled run of `COMMIT` at `START`. */
    function context(fields: Partial<PlanContext> = {}): PlanContext {
      return {
        repository: 'remote-oss/remote',
        runId: '900',
        commit: COMMIT,
        start: START,
        replace: false,
        reason: '',
        ...fields,
      };
    }

    /** Answers the jobs of the run `runId` with `jobs`, as concluded. */
    function jobsOfRun(
      runId: number,
      jobs: Array<[string, string | null]>,
    ): void {
      routes.set(`/actions/runs/${String(runId)}/jobs`, {
        total_count: jobs.length,
        jobs: jobs.map(([name, conclusion]) => ({name, conclusion})),
      });
    }

    /** The name prerelease.yml gives a publish job. */
    function publishJob(
      folder: string,
      version: string,
      commit: string,
    ): string {
      return `publish ${folder} ${version} from ${commit}`;
    }

    beforeEach(() => {
      workspace = new TemporaryWorkspace('prerelease');
      workspace.write('tools/release-packages.json', [
        'remote-containers',
        'remote-explorer',
        'remote-ssh',
        'remote-ssh-edit',
      ]);
      for (const [folder, version] of [
        ['remote-containers', '0.1.0'],
        ['remote-explorer', '0.1.1'],
        ['remote-ssh', '0.1.0'],
        ['remote-ssh-edit', '0.1.1'],
      ] as const) {
        workspace.writeManifest(folder, {publisher: 'remote-oss', version});
      }
      requests = [];
      published = {
        'remote-oss.remote-containers': ['0.1.0'],
        'remote-oss.remote-explorer': ['0.1.0', '0.1.1'],
        'remote-oss.remote-ssh': ['0.1.0'],
        'remote-oss.remote-ssh-edit': ['0.1.0', '0.1.1'],
      };
      routes = new Map<string, unknown>([
        [CI_RUNS, {workflow_runs: [{id: 700, status: 'completed'}]}],
        [PRERELEASE_RUNS, {workflow_runs: []}],
      ]);
      jobsOfRun(700, [
        ['checks', 'success'],
        ['ci-gate', 'success'],
      ]);
    });

    afterEach(() => {
      workspace.remove();
    });

    it('builds every package of a green head that has no pre-release yet, with its version and newest release', async () => {
      const plan = await planOf(workspace.root, context(), readers);
      deepStrictEqual(plan, {
        packages: [
          {
            folder: 'remote-containers',
            name: 'remote-containers',
            version: '0.3.2026120306',
          },
          {
            folder: 'remote-explorer',
            name: 'remote-explorer',
            version: '0.3.2026120306',
            release: {version: '0.1.1', commit: '5'.repeat(40)},
          },
          {
            folder: 'remote-ssh',
            name: 'remote-ssh',
            version: '0.3.2026120306',
            release: {version: '0.1.0', commit: '2'.repeat(40)},
          },
          {
            folder: 'remote-ssh-edit',
            name: 'remote-ssh-edit',
            version: '0.3.2026120306',
            release: {version: '0.1.1', commit: '3'.repeat(40)},
          },
        ],
        notes: [
          'remote-containers: 0.3.2026120306 from ccccccc',
          'remote-explorer: 0.3.2026120306 from ccccccc',
          'remote-ssh: 0.3.2026120306 from ccccccc',
          'remote-ssh-edit: 0.3.2026120306 from ccccccc',
        ],
        refused: [],
      });
    });

    it('builds nothing, with a note, when the head has no push run, an unfinished one, or a ci-gate that is not success', async () => {
      const notes: string[][] = [];
      routes.set(CI_RUNS, {workflow_runs: []});
      notes.push((await planOf(workspace.root, context(), readers)).notes);
      routes.set(CI_RUNS, {
        workflow_runs: [{id: 701, status: 'in_progress'}],
      });
      notes.push((await planOf(workspace.root, context(), readers)).notes);
      routes.set(CI_RUNS, {
        workflow_runs: [{id: 700, status: 'completed'}],
      });
      jobsOfRun(700, [['ci-gate', 'failure']]);
      notes.push((await planOf(workspace.root, context(), readers)).notes);
      jobsOfRun(700, [['checks', 'success']]);
      notes.push((await planOf(workspace.root, context(), readers)).notes);
      deepStrictEqual(notes, [
        ["no pre-release: main's head ccccccc has no push run of ci.yml"],
        ["no pre-release: main's head ccccccc's push run 701 hasn't finished"],
        [
          "no pre-release: main's head ccccccc's push run 700 has ci-gate failure, not success",
        ],
        [
          "no pre-release: main's head ccccccc's push run 700 has ci-gate missing, not success",
        ],
      ]);
    });

    it("reads a run's jobs page by page until it has them all", async () => {
      let page = 0;
      const paged: PlanReaders = {
        ...readers,
        github: async resource => {
          if (resource.includes('/jobs')) {
            page += 1;
            return Promise.resolve({
              total_count: 2,
              jobs: [
                {
                  name: page === 1 ? 'checks' : 'ci-gate',
                  conclusion: 'success',
                },
              ],
            });
          }
          return readers.github(resource);
        },
      };
      deepStrictEqual(
        [await gateProblem(paged, 'remote-oss/remote', COMMIT), page],
        [undefined, 2],
      );
    });

    it("skips a package whose newest pre-release came from this commit, or is today's, and reads no further runs once each has one", async () => {
      routes.set(PRERELEASE_RUNS, {
        workflow_runs: [
          {id: 900, status: 'in_progress'},
          {id: 899, status: 'completed'},
          {id: 898, status: 'completed'},
          {id: 897, status: 'completed'},
          {id: 896, status: 'completed'},
        ],
      });
      jobsOfRun(899, [
        ['plan', 'success'],
        [publishJob('remote-ssh', '0.3.2026120300', EARLIER), 'success'],
        [publishJob('remote-containers', '0.3.2026120300', EARLIER), 'failure'],
      ]);
      jobsOfRun(898, [
        [publishJob('remote-containers', '0.3.2026120200', COMMIT), 'success'],
        [publishJob('remote-ssh', '0.3.2026120200', EARLIER), 'success'],
      ]);
      jobsOfRun(897, [
        [publishJob('remote-explorer', '0.3.2026120100', EARLIER), 'success'],
        [publishJob('remote-ssh-edit', '0.3.2026120100', EARLIER), 'success'],
      ]);
      const plan = await planOf(workspace.root, context(), readers);
      deepStrictEqual(
        [
          plan.packages.map(planned => planned.folder),
          plan.notes,
          requests
            .filter(resource => resource.includes('/jobs'))
            .map(resource => /runs\/(\d+)\/jobs/.exec(resource)?.[1]),
        ],
        [
          ['remote-explorer', 'remote-ssh-edit'],
          [
            'remote-containers: skipped, its newest pre-release 0.3.2026120200 came from this commit',
            'remote-explorer: 0.3.2026120306 from ccccccc',
            "remote-ssh: skipped, 0.3.2026120300 is today's pre-release already",
            'remote-ssh-edit: 0.3.2026120306 from ccccccc',
          ],
          ['700', '899', '898', '897'],
        ],
      );
    });

    it('a replacement with a reason lifts the one-a-day rule only, and one without a reason builds nothing', async () => {
      routes.set(PRERELEASE_RUNS, {
        workflow_runs: [{id: 899, status: 'completed'}],
      });
      jobsOfRun(899, [
        [publishJob('remote-ssh', '0.3.2026120300', EARLIER), 'success'],
        [publishJob('remote-explorer', '0.3.2026120300', COMMIT), 'success'],
      ]);
      published['remote-oss.remote-ssh'] = ['0.1.0', '0.3.2026120300'];
      const replaced = await planOf(
        workspace.root,
        context({replace: true, reason: '  the 00:00 build lost its icon  '}),
        readers,
      );
      const unexplained = await planOf(
        workspace.root,
        context({replace: true, reason: ' '}),
        readers,
      );
      deepStrictEqual(
        [
          replaced.packages.map(planned => planned.folder),
          replaced.notes.slice(0, 3),
          unexplained,
        ],
        [
          ['remote-containers', 'remote-ssh', 'remote-ssh-edit'],
          [
            'a replacement: the 00:00 build lost its icon',
            'remote-containers: 0.3.2026120306 from ccccccc',
            'remote-explorer: skipped, its newest pre-release 0.3.2026120300 came from this commit',
          ],
          {packages: [], notes: [], refused: ['a replacement needs a reason']},
        ],
      );
    });

    it("refuses a version at or below Open VSX's, Open VSX's versions it can't read, and a tag above the manifest's major", async () => {
      published['remote-oss.remote-containers'] = ['0.3.2026120306'];
      published['remote-oss.remote-ssh'] = new Error('Open VSX answered 503');
      workspace.writeManifest('remote-explorer', {
        publisher: 'remote-oss',
        version: '0.1',
      });
      const plan = await planOf(workspace.root, context(), readers);
      deepStrictEqual(
        [plan.packages.map(planned => planned.folder), plan.refused],
        [
          ['remote-ssh-edit'],
          [
            'remote-containers: 0.3.2026120306 is not above 0.3.2026120306, which Open VSX holds',
            "remote-explorer: the manifest's version 0.1 is not major.minor.patch",
            "remote-ssh: Open VSX's versions of remote-oss.remote-ssh can't be read: Open VSX answered 503",
          ],
        ],
      );
    });

    it('earlier publishes leave out the run itself and a job name of another shape', async () => {
      routes.set(PRERELEASE_RUNS, {
        workflow_runs: [
          {id: 900, status: 'in_progress'},
          {id: 899, status: 'completed'},
        ],
      });
      jobsOfRun(900, [
        [publishJob('remote-ssh', '0.3.2026120306', COMMIT), 'success'],
      ]);
      jobsOfRun(899, [
        ['publish remote-ssh', 'success'],
        [publishJob('remote-ssh', '0.3.2026120206', EARLIER), 'success'],
      ]);
      deepStrictEqual(
        [
          ...(
            await earlierPublishes(readers, 'remote-oss/remote', '900', [
              'remote-ssh',
              'remote-x',
            ])
          ).values(),
        ],
        [{folder: 'remote-ssh', version: '0.3.2026120206', commit: EARLIER}],
      );
    });

    it('a GitHub answer without its list is an error the plan passes on', async () => {
      routes.set(CI_RUNS, {message: 'Not Found'});
      strictEqual(
        await rejectedOf(() => planOf(workspace.root, context(), readers)),
        "GitHub's answer holds no workflow_runs",
      );
    });

    describe('the command', () => {
      /** Runs `command` with `environment` and the fake readers, and gives its exit code, outputs and notes. */
      async function invoke(
        command: string | undefined,
        environment: Record<string, string>,
      ): Promise<[number, string[], string[]]> {
        const outputs: string[] = [];
        const notes: string[] = [];
        const code = await runCommand(
          command,
          workspace.root,
          {PRERELEASE_SHA: COMMIT, ...environment},
          {
            output: line => outputs.push(line),
            note: line => notes.push(line),
          },
          readers,
        );
        return [code, outputs, notes];
      }

      it('plan prints the packages and the refusals for the step outputs, and the notes to the log', async () => {
        published['remote-oss.remote-containers'] = ['0.5.0'];
        const [code, outputs, notes] = await invoke('plan', {
          GITHUB_REPOSITORY: 'remote-oss/remote',
          GITHUB_RUN_ID: '900',
        });
        const refusal =
          /^remote-containers: 0\.3\.(\d{10}) is not above 0\.5\.0, which Open VSX holds$/;
        const [refused] = JSON.parse(
          String(outputs[1]?.slice('refused='.length)),
        ) as string[];
        deepStrictEqual(
          [
            code,
            outputs.map(line => line.split('=')[0]),
            isDatePatch(String(refusal.exec(String(refused))?.[1])),
            notes.at(-1),
          ],
          [0, ['packages', 'refused'], true, `refused: ${String(refused)}`],
        );
      });

      it('refuses a pinned commit that is no full sha, an unknown command, and passes an error on as exit 1', async () => {
        deepStrictEqual(
          [
            await invoke('plan', {PRERELEASE_SHA: 'main'}),
            await invoke('plan', {PRERELEASE_SHA: ''}),
            await invoke('other', {}),
            await invoke('pack', {
              PRERELEASE_PACKAGES:
                '[{"folder":"remote-x","name":"x","version":"0.3.2026120306"}]',
            }),
          ].map(([code, , notes]) => [code, notes]),
          [
            [1, ['PRERELEASE_SHA is main, not a full commit sha']],
            [1, ['PRERELEASE_SHA is unset, not a full commit sha']],
            [1, ['usage: prerelease.ts plan | pack (not other)']],
            [1, ['no package folder packages/remote-x']],
          ],
        );
      });

      it('pack with nothing planned packs nothing and prints empty hashes', async () => {
        const [code, outputs] = await invoke('pack', {});
        deepStrictEqual([code, outputs], [0, ['hashes={}']]);
      });

      it('runs from the command line: the outputs on stdout, the notes on stderr and in the step summary when there is one', () => {
        const summary = path.join(workspace.root, 'summary.md');
        workspace.write('summary.md', '');
        const runner = Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) =>
              !name.startsWith('PRERELEASE_') && name !== 'GITHUB_STEP_SUMMARY',
          ),
        );
        const tool = path.join(REPOSITORY_ROOT, 'tools/prerelease.ts');
        const packed = spawnSync(process.execPath, [tool, 'pack'], {
          encoding: 'utf8',
          env: {...runner, PRERELEASE_SHA: COMMIT, PRERELEASE_PACKAGES: '[]'},
        });
        const unpinned = spawnSync(process.execPath, [tool, 'plan'], {
          encoding: 'utf8',
          env: {...runner, GITHUB_STEP_SUMMARY: summary},
        });
        deepStrictEqual(
          [
            [packed.status, packed.stdout],
            [unpinned.status, unpinned.stderr, readFileSync(summary, 'utf8')],
          ],
          [
            [0, 'hashes={}\n'],
            [
              1,
              'prerelease: PRERELEASE_SHA is unset, not a full commit sha\n',
              '- PRERELEASE_SHA is unset, not a full commit sha\n',
            ],
          ],
        );
      });
    });

    it('pack packs a planned pack with the real vsce into a VSIX with the property and the version, gives its sha256, and leaves the manifest and CHANGELOG as they were', async function () {
      this.timeout(60000);
      writeCodelessPack(workspace);
      const outputs: string[] = [];
      const notes: string[] = [];
      const code = await runCommand(
        'pack',
        workspace.root,
        {
          PRERELEASE_SHA: COMMIT,
          PRERELEASE_PACKAGES: JSON.stringify([
            {
              folder: 'remote-extensionpack',
              name: 'vscode-remote-extensionpack',
              version: '0.3.2026120306',
            },
          ]),
        },
        {output: line => outputs.push(line), note: line => notes.push(line)},
      );
      const vsix = path.join(
        workspace.root,
        'dist/prerelease/vscode-remote-extensionpack-0.3.2026120306.vsix',
      );
      const hash = sha256Of(readFileSync(vsix));
      deepStrictEqual(
        [
          code,
          vsixChannelFacts(vsix),
          outputs,
          notes,
          ['package.json', 'CHANGELOG.md'].map(file =>
            readFileSync(
              path.join(workspace.root, 'packages/remote-extensionpack', file),
              'utf8',
            ),
          ),
        ],
        [
          0,
          {version: '0.3.2026120306', preRelease: 'true'},
          [`hashes=${JSON.stringify({'remote-extensionpack': hash})}`],
          [`remote-extensionpack: sha256 ${hash}`],
          [
            readFileSync(
              path.join(
                workspace.root,
                'packages/remote-extensionpack/package.json',
              ),
              'utf8',
            ),
            '# Changelog\n\n## Next release\n\n- a change\n',
          ],
        ],
      );
    });

    it('refuses a packed VSIX whose manifest lacks the property or has another version, naming its package', function () {
      this.timeout(60000);
      writeCodelessPack(workspace);
      packageExtensions(workspace.root, ['remote-extensionpack']);
      const releaseVsix = path.join(
        workspace.root,
        'dist/vscode-remote-extensionpack-0.1.0.vsix',
      );
      /** A vsce that lists the pack's files and packs the release VSIX, as a vsce without `--pre-release` would. */
      function releasePacker(vsceArguments: string[]): string {
        if (vsceArguments[0] === 'package') {
          copyFileSync(releaseVsix, String(vsceArguments.at(-1)));
        }
        return 'package.json\nLICENSE\nREADME.md\n';
      }
      strictEqual(
        thrownOf(() =>
          packPlanned(
            workspace.root,
            COMMIT,
            [
              {
                folder: 'remote-extensionpack',
                name: 'vscode-remote-extensionpack',
                version: '0.3.2026120306',
              },
            ],
            releasePacker,
          ),
        ),
        [
          'remote-extensionpack: the manifest\'s Microsoft.VisualStudio.Code.PreRelease is missing, not "true"',
          "remote-extensionpack: the manifest's version is 0.1.0, not 0.3.2026120306",
        ].join('\n'),
      );
    });
  });

  describe('the readers', () => {
    let server: Server;
    let base: string;
    let seen: Array<{url: string; authorization: string | undefined}>;

    before(async () => {
      seen = [];
      server = createServer((request, response) => {
        const url = String(request.url);
        seen.push({url, authorization: request.headers.authorization});
        const offset = Number(
          new URL(url, 'http://stand-in').searchParams.get('offset'),
        );
        const answers: Array<[RegExp, number, unknown]> = [
          [/^\/repos\/ok/, 200, {workflow_runs: []}],
          [
            /^\/api\/remote-oss\/paged\/versions/,
            200,
            {
              offset,
              totalSize: 150,
              versions: Object.fromEntries(
                [...Array(offset === 0 ? 100 : 50).keys()].map(index => [
                  `0.1.${String(offset + index)}`,
                  'url',
                ]),
              ),
            },
          ],
          [/^\/api\/remote-oss\/empty\/versions/, 200, {totalSize: 0}],
        ];
        const [, status, answer] = answers.find(([pattern]) =>
          pattern.test(url),
        ) ?? [/./, 404, {error: 'no such call'}];
        response.writeHead(status, {'content-type': 'application/json'});
        response.end(JSON.stringify(answer));
      });
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    });

    after(async () => {
      await new Promise(resolve => server.close(resolve));
    });

    it("GitHub's reader sends the token and parses the answer, and names a status that isn't ok", async () => {
      const read = githubReader(base, 'stand-in-token');
      const answer = await read('/repos/ok');
      const authorization = seen.at(-1)?.authorization;
      deepStrictEqual(
        [answer, authorization, await rejectedOf(() => read('/repos/missing'))],
        [
          {workflow_runs: []},
          'Bearer stand-in-token',
          'GitHub answered 404 to /repos/missing',
        ],
      );
    });

    it("Open VSX's reader reads every page of versions, an empty list, and names a status that isn't ok", async () => {
      const read = openVsxReader(base);
      const versions = await read('remote-oss', 'paged');
      deepStrictEqual(
        [
          versions.length,
          versions[0],
          versions.at(-1),
          await read('remote-oss', 'empty'),
          await rejectedOf(() => read('remote-oss', 'missing')),
        ],
        [
          150,
          '0.1.0',
          '0.1.149',
          [],
          'Open VSX answered 404 to /api/remote-oss/missing/versions?size=100&offset=0',
        ],
      );
    });

    describe("the runner's readers", () => {
      let folders: TemporaryWorkspace;

      /** Runs git with `gitArguments` in `folder`, without the global or system configuration, and gives its output. */
      function gitOutput(folder: string, ...gitArguments: string[]): string {
        return spawnSync('git', gitArguments, {
          cwd: path.join(folders.root, folder),
          encoding: 'utf8',
          input: 'a blob\n',
          env: {
            ...process.env,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
          },
        }).stdout;
      }

      before(() => {
        folders = new TemporaryWorkspace('prerelease-readers');
        folders.write('origin/.keep', '');
        folders.write('clone/.keep', '');
        folders.write('plain/.keep', '');
      });

      after(() => {
        folders.remove();
      });

      it("read GitHub and Open VSX where the environment says, with its token, and the release tags of the repository's origin", async () => {
        gitOutput('origin', 'init', '-q', '--bare');
        const blob = gitOutput('origin', 'hash-object', '-w', '--stdin').trim();
        gitOutput('origin', 'update-ref', 'refs/tags/remote-ssh-v0.2.0', blob);
        gitOutput('origin', 'update-ref', 'refs/tags/other-v1.0.0', blob);
        gitOutput('clone', 'init', '-q');
        gitOutput('clone', 'remote', 'add', 'origin', '../origin');
        const readers = defaultReaders(path.join(folders.root, 'clone'), {
          GITHUB_API_URL: base,
          OPEN_VSX_URL: base,
          GH_TOKEN: 'runner-token',
        });
        deepStrictEqual(
          [
            await readers.github('/repos/ok'),
            seen.at(-1)?.authorization,
            await readers.openVsxVersions('remote-oss', 'empty'),
            readers.releaseTags(),
          ],
          [
            {workflow_runs: []},
            'Bearer runner-token',
            [],
            `${blob}\trefs/tags/remote-ssh-v0.2.0\n`,
          ],
        );
      });

      it('name a repository whose origin git cannot list, with the public URLs by default', () => {
        strictEqual(
          thrownOf(() =>
            defaultReaders(path.join(folders.root, 'plain'), {}).releaseTags(),
          ).startsWith('git ls-remote --tags failed: '),
          true,
        );
      });
    });
  });
});
