import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import type {IssueFacts, Lookups} from './check-known-reds.ts';
import type {KnownRed, LaunchOutcome} from './known-reds.ts';
import {failedRow, routedAnswer} from './night-fixtures.ts';
import type {LaunchRecord} from './night-outcomes.ts';
import {
  jobNamesOf,
  jobProblems,
  LAUNCHES_STEP,
  launchLabelsOf,
  type NightJob,
  type NightPlan,
  nightProblems,
  type NightReaders,
  type NightRun,
  partJobName,
  provenanceProblems,
  readNightPlan,
  redProblems,
} from './prerelease-night.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** The night's commit, and another. */
const COMMIT = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);

/** The repository the nights run in. */
const REPOSITORY = 'remote-oss/remote';

/** A finished scheduled run of ci.yml on main of `COMMIT`, in its first attempt: a night the plan may build. */
const NIGHT: NightRun = {
  id: 700,
  path: '.github/workflows/ci.yml',
  event: 'schedule',
  head_branch: 'main',
  head_sha: COMMIT,
  run_attempt: 1,
  status: 'completed',
  repository: {full_name: REPOSITORY},
  head_repository: {full_name: REPOSITORY},
};

/** A ci.yml with a job of a static name, a job named by its key, and the part jobs, as prettier writes them. */
const WORKFLOW = [
  'name: ci',
  'on:',
  '  schedule:',
  "    - cron: '43 4 * * *'",
  'jobs:',
  '  checks:',
  '    name: checks',
  '    steps:',
  '      - name: not a job',
  '  unit:',
  '    runs-on: ubuntu-24.04',
  '  acceptance-vscodium:',
  '    name: acceptance (vscodium, ${{ matrix.part.name }})',
  '  acceptance-vscodium-containers:',
  "    name: 'acceptance (vscodium, ${{ matrix.part.name }})'",
  '  acceptance-vscodium-cli:',
  '    name: acceptance (vscodium, ${{ matrix.part.name }})',
  '  ci-gate:',
  '    name: ci-gate',
  '',
].join('\n');

/** A launch's record with an outcome that ended with `failures`. */
function recordOf(
  label: string,
  failures: LaunchOutcome['failures'] = [],
): LaunchRecord {
  return {
    label,
    kind: 'plain',
    exitCode: failures.length === 0 ? 0 : 1,
    outcome: {ended: true, failures, passes: []},
  };
}

/** A job that ended `conclusion`, its steps failed as named. */
function jobOf(
  name: string,
  conclusion: string | null,
  failed: readonly string[] = [],
): NightJob {
  return {
    name,
    conclusion,
    steps: [
      {name: 'Set up job', conclusion: 'success'},
      ...failed.map(step => ({name: step, conclusion: 'failure'})),
    ],
  };
}

/** A listed known red of a row of `suite/a.test.ts` in `launch`, on `platform`. */
function entryOf(
  launch: string,
  title: string,
  fields: Partial<KnownRed> = {},
): KnownRed {
  return {
    launch,
    file: 'suite/a.test.ts',
    title,
    platform: 'linux',
    card: 41,
    owner: 'bot-iris',
    evidence: 600,
    added: '2026-12-07',
    ...fields,
  };
}

/** Lookups that answer each issue from `issues` (open when unnamed) and each run as a scheduled run of main. */
function lookupsOf(issues: Record<number, IssueFacts> = {}): Lookups {
  return {
    issue: async issue =>
      Promise.resolve(issues[issue] ?? {state: 'open', pullRequest: false}),
    runFacts: async () =>
      Promise.resolve({
        branch: 'main',
        event: 'schedule',
        repository: REPOSITORY,
      }),
  };
}

describe('prerelease-night: the night a pre-release is built from (ADR-0017, decision 2)', () => {
  let workspace: TemporaryWorkspace;
  let downloads: string;

  /** Writes the night's plan: `parts` for acceptance-vscodium, none for the other part jobs. */
  function writePlan(parts: NightPlan['acceptance-vscodium']): void {
    workspace.write('downloads/night-plan/night-plan.json', {
      'acceptance-vscodium': parts,
      'acceptance-vscodium-containers': [],
      'acceptance-vscodium-cli': [],
    });
  }

  /** Writes `records` to the outcomes of the part at `index` of acceptance-vscodium. */
  function writeRecords(index: number, records: readonly LaunchRecord[]): void {
    for (const record of records) {
      workspace.write(
        `downloads/outcomes-acceptance-vscodium-${String(index)}/${record.label}.json`,
        record,
      );
    }
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('prerelease-night');
    downloads = path.join(workspace.root, 'downloads');
  });

  afterEach(() => {
    workspace.remove();
  });

  describe('the run', () => {
    it('passes a finished scheduled run of ci.yml on main of this repository and the commit, in its first attempt', () => {
      deepStrictEqual(provenanceProblems(NIGHT, REPOSITORY, COMMIT), []);
    });

    it("names each way a run isn't such a night: another workflow, event, branch or repository, a rerun, an unfinished run, another commit", () => {
      deepStrictEqual(
        [
          provenanceProblems(
            {
              ...NIGHT,
              path: '.github/workflows/platform.yml',
              event: 'push',
              head_branch: null,
              head_repository: {full_name: 'someone/remote'},
              run_attempt: 2,
              status: 'in_progress',
              head_sha: OTHER,
            },
            REPOSITORY,
            COMMIT,
          ),
          provenanceProblems(
            {...NIGHT, repository: {full_name: 'someone/remote'}},
            REPOSITORY,
            COMMIT,
          ),
        ],
        [
          [
            'run 700 is a run of .github/workflows/platform.yml, not .github/workflows/ci.yml',
            'run 700 is a push run, not a scheduled one',
            'run 700 ran on null, not main',
            'run 700 ran the code of someone/remote, not remote-oss/remote',
            'run 700 is in its attempt 2; only a first attempt counts',
            'run 700 is in_progress, not finished',
            'run 700 ran ddddddd, not the pinned ccccccc',
          ],
          ['run 700 ran in someone/remote, not remote-oss/remote'],
        ],
      );
    });
  });

  describe("the workflow's jobs and the parts' launches", () => {
    it("reads each job's key and the pattern of its names, a quoted or an expanded name too, and stops at the next top-level key", () => {
      const jobs = jobNamesOf(
        `${WORKFLOW}env:\n  other:\n    name: not a job\n`,
      );
      deepStrictEqual(
        [
          jobs.map(eachJob => eachJob.jobKey),
          jobs[0]?.names.test('checks'),
          jobs[1]?.names.test('unit'),
          jobs[2]?.names.test('acceptance (vscodium, ssh 3/37)'),
          jobs[2]?.names.test('acceptance (vscodium, ${{ matrix.part.name }})'),
          jobs[3]?.names.test('acceptance (vscodium, containers 1/43)'),
          jobs[2]?.names.test('acceptance (vscodium)'),
          jobNamesOf('name: ci\n'),
        ],
        [
          [
            'checks',
            'unit',
            'acceptance-vscodium',
            'acceptance-vscodium-containers',
            'acceptance-vscodium-cli',
            'ci-gate',
          ],
          true,
          true,
          true,
          true,
          true,
          false,
          [],
        ],
      );
    });

    it("gives a part's launch labels, an entry with some of its files by its label", () => {
      deepStrictEqual(
        launchLabelsOf(
          'ssh-core, containers-b:tests/a.test.ts+tests/b.test.ts,,',
        ),
        ['ssh-core', 'containers-b'],
      );
    });

    it("reads the night's plan, and none when the night left none, a broken one, or one without a part job", () => {
      const missing = readNightPlan(downloads);
      writePlan([{name: 'ssh 1/1', launches: 'ssh-core'}]);
      const planned = readNightPlan(downloads);
      workspace.write('downloads/night-plan/night-plan.json', '{');
      const broken = readNightPlan(downloads);
      workspace.write('downloads/night-plan/night-plan.json', {
        'acceptance-vscodium': [],
      });
      deepStrictEqual(
        [
          missing,
          planned?.['acceptance-vscodium'],
          broken,
          readNightPlan(downloads),
        ],
        [
          undefined,
          [{name: 'ssh 1/1', launches: 'ssh-core'}],
          undefined,
          undefined,
        ],
      );
    });
  });

  describe('the jobs', () => {
    const PART = 'ssh 1/1';

    beforeEach(() => {
      writePlan([{name: PART, launches: 'ssh-core,ssh-forward'}]);
    });

    /** The jobs of a night whose part ended `part` with its steps failed as named, every other job as given. */
    function nightJobs(
      part: NightJob,
      others: readonly NightJob[] = [],
    ): NightJob[] {
      return [
        jobOf('checks', 'success'),
        jobOf('unit', 'skipped'),
        part,
        jobOf('ci-gate', 'failure', [
          'A failed or cancelled job fails the gate',
        ]),
        ...others,
      ];
    }

    it('passes green and skipped jobs, a red sum job, and a part red in its launches alone with a red row of its own', () => {
      writeRecords(0, [
        recordOf('ssh-core', [failedRow('c1-one')]),
        recordOf('ssh-forward'),
      ]);
      deepStrictEqual(
        jobProblems(
          nightJobs(jobOf(partJobName(PART), 'failure', [LAUNCHES_STEP])),
          WORKFLOW,
          readNightPlan(downloads),
          downloads,
        ),
        [],
      );
    });

    it('refuses a skipped part the plan gave and a skipped job the nightly runs, and passes a job skipped by design', () => {
      writeRecords(0, [recordOf('ssh-core'), recordOf('ssh-forward')]);
      const planned = `${WORKFLOW}  vscodium-plan:\n    name: vscodium-plan\n`;
      deepStrictEqual(
        [
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'skipped')),
            WORKFLOW,
            readNightPlan(downloads),
            downloads,
          ),
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'success'), [
              jobOf('vscodium-plan', 'skipped'),
            ]),
            planned,
            readNightPlan(downloads),
            downloads,
          ),
        ],
        [
          [
            'acceptance (vscodium, ssh 1/1) was skipped, though the night needs it',
          ],
          ['vscodium-plan was skipped, though the night needs it'],
        ],
      );
    });

    it('refuses a red, cancelled, timed-out or unfinished job beyond the parts, and a part that failed in another step or with no red row', () => {
      writeRecords(0, [recordOf('ssh-core'), recordOf('ssh-forward')]);
      deepStrictEqual(
        [
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'success'), [
              jobOf('checks', 'failure'),
              jobOf('unit', 'cancelled'),
              jobOf('acceptance (genuine 1.139.1)', 'timed_out'),
              jobOf('acceptance-pr', null),
            ]),
            WORKFLOW,
            readNightPlan(downloads),
            downloads,
          ),
          jobProblems(
            nightJobs(
              jobOf(partJobName(PART), 'failure', [
                'Run pnpm install --frozen-lockfile',
                LAUNCHES_STEP,
              ]),
            ),
            WORKFLOW,
            readNightPlan(downloads),
            downloads,
          ),
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'failure', [LAUNCHES_STEP])),
            WORKFLOW,
            readNightPlan(downloads),
            downloads,
          ),
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'cancelled')),
            WORKFLOW,
            readNightPlan(downloads),
            downloads,
          ),
        ],
        [
          [
            'checks ended failure',
            'unit ended cancelled',
            'acceptance (genuine 1.139.1) ended timed_out',
            'acceptance-pr ended unfinished',
          ],
          [
            `acceptance (vscodium, ssh 1/1) failed in Run pnpm install --frozen-lockfile, ${LAUNCHES_STEP}, not in its launches alone`,
          ],
          [
            'acceptance (vscodium, ssh 1/1) failed with no red row in its records',
          ],
          ['acceptance (vscodium, ssh 1/1) ended cancelled'],
        ],
      );
    });

    it('refuses a job of ci.yml not in the run, a planned part with no job, a planned launch with no record, and a night with no plan', () => {
      writeRecords(0, [recordOf('ssh-core')]);
      const withPart = jobProblems(
        nightJobs(jobOf(partJobName(PART), 'success')).filter(
          eachJob => eachJob.name !== 'unit',
        ),
        WORKFLOW,
        readNightPlan(downloads),
        downloads,
      );
      const withoutPart = jobProblems(
        nightJobs(jobOf('acceptance (vscodium, ssh 1/2)', 'success')),
        WORKFLOW,
        readNightPlan(downloads),
        downloads,
      );
      deepStrictEqual(
        [
          withPart,
          withoutPart,
          jobProblems(
            nightJobs(jobOf(partJobName(PART), 'success')),
            WORKFLOW,
            undefined,
            downloads,
          ),
        ],
        [
          [
            "ci.yml's job unit isn't in the run",
            'acceptance (vscodium, ssh 1/1): the launch ssh-forward left no record',
          ],
          ['the planned part ssh 1/1 has no job in the run'],
          ['the night left no plan of its parts (night-plan)'],
        ],
      );
    });
  });

  describe('the reds', () => {
    it('passes a red row a whole linux entry lists, each entry matched once', () => {
      const entry = entryOf('ssh-core', 'c1-one');
      deepStrictEqual(
        redProblems(
          [
            {
              launch: 'ssh-core',
              file: 'suite/a.test.ts',
              title: 'c1-one',
              message: 'x',
            },
            {
              launch: 'ssh-core',
              file: 'suite/a.test.ts',
              title: 'c1-one',
              message: 'y',
            },
          ],
          [entryOf('ssh-core', 'c1-one', {platform: 'windows'}), entry],
        ),
        {problems: [], matched: [entry]},
      );
    });

    it("refuses a launch red as a whole, a row no entry lists, one only another platform's entry lists, and one an entry lists without its issue, owner or evidence", () => {
      const reds = ['c1-one', 'c2-two', 'c3-three', 'c4-four', 'c5-five'].map(
        title => ({
          launch: 'ssh-core',
          file: 'suite/a.test.ts',
          title,
          message: 'failed',
        }),
      );
      deepStrictEqual(
        redProblems(
          [
            {launch: 'ssh-forward', message: 'a hook failed: before all: boom'},
            ...reds,
          ],
          [
            entryOf('ssh-core', 'c2-two', {platform: 'macos'}),
            entryOf('ssh-core', 'c3-three', {card: 0}),
            entryOf('ssh-core', 'c4-four', {owner: ''}),
            entryOf('ssh-core', 'c5-five', {evidence: 1.5}),
          ],
        ).problems,
        [
          'ssh-forward: a hook failed: before all: boom',
          ...['c1-one', 'c2-two', 'c3-three', 'c4-four', 'c5-five'].map(
            title =>
              `ssh-core: suite/a.test.ts: ${title} is red, and no linux entry of tools/known-reds.json lists it`,
          ),
        ],
      );
    });
  });

  describe('the night', () => {
    let routes: Map<string, unknown>;
    let requests: string[];

    /** Readers that answer from `routes`, recording each request, with the issues `issues`. */
    function readersOf(issues: Record<number, IssueFacts> = {}): NightReaders {
      return {
        github: async resource => routedAnswer(routes, requests, resource),
        knownRedLookups: lookupsOf(issues),
      };
    }

    /** The problems of the night 700 of `COMMIT`, with `readers`. */
    async function problemsOf(
      readers: NightReaders = readersOf(),
      night = '700',
    ): Promise<string[]> {
      return nightProblems(readers, {
        repository: REPOSITORY,
        night,
        commit: COMMIT,
        root: workspace.root,
        downloads,
      });
    }

    beforeEach(() => {
      requests = [];
      workspace.write('.github/workflows/ci.yml', WORKFLOW);
      workspace.write('tools/known-reds.json', [entryOf('ssh-core', 'c1-one')]);
      writePlan([{name: 'ssh 1/1', launches: 'ssh-core'}]);
      writeRecords(0, [recordOf('ssh-core', [failedRow('c1-one')])]);
      routes = new Map<string, unknown>([
        ['/actions/runs/700$', NIGHT],
        ['workflows/ci\\.yml/runs', {workflow_runs: [NIGHT]}],
        [
          '/actions/runs/700/attempts/1/jobs',
          {
            total_count: 6,
            jobs: [
              jobOf('checks', 'success'),
              jobOf('unit', 'success'),
              jobOf(partJobName('ssh 1/1'), 'failure', [LAUNCHES_STEP]),
              jobOf('ci-gate', 'failure', ['the gate']),
              jobOf(partJobName('containers 1/1'), 'skipped'),
              jobOf(partJobName('cli 1/1'), 'skipped'),
            ],
          },
        ],
      ]);
    });

    it("builds a night whose only red is a listed row whose issue is open, reading the run, the newest night and the first attempt's jobs", async () => {
      deepStrictEqual(
        [await problemsOf(), requests],
        [
          [],
          [
            '/repos/remote-oss/remote/actions/runs/700',
            '/repos/remote-oss/remote/actions/workflows/ci.yml/runs?event=schedule&branch=main&status=completed&per_page=1',
            '/repos/remote-oss/remote/actions/runs/700/attempts/1/jobs?per_page=100&page=1',
          ],
        ],
      );
    });

    it("refuses a night whose listed red's issue is closed now", async () => {
      deepStrictEqual(
        await problemsOf(
          readersOf({41: {state: 'closed', pullRequest: false}}),
        ),
        [
          '#41 is closed: remove its entry for ssh-core: suite/a.test.ts: c1-one',
        ],
      );
    });

    it("refuses a night with an unlisted red, and reads no jobs of a run that isn't the newest night or isn't a night", async () => {
      workspace.write('tools/known-reds.json', []);
      const unlisted = await problemsOf();
      routes.set('workflows/ci\\.yml/runs', {
        workflow_runs: [{...NIGHT, id: 701}],
      });
      const older = await problemsOf();
      routes.set('workflows/ci\\.yml/runs', {workflow_runs: []});
      routes.set('/actions/runs/700$', {...NIGHT, event: 'workflow_dispatch'});
      requests = [];
      const dispatched = await problemsOf();
      deepStrictEqual(
        [
          unlisted,
          older,
          dispatched,
          requests.some(resource => resource.includes('/jobs')),
        ],
        [
          [
            'ssh-core: suite/a.test.ts: c1-one is red, and no linux entry of tools/known-reds.json lists it',
          ],
          ["run 700 isn't the newest finished nightly; run 701 is"],
          [
            'run 700 is a workflow_dispatch run, not a scheduled one',
            "run 700 isn't the newest finished nightly; there is none",
          ],
          false,
        ],
      );
    });

    it("reads the first attempt's jobs page by page until it has them all, and reads a tree without ci.yml or downloads as a night with no jobs to find", async () => {
      let page = 0;
      const base = readersOf();
      const paged: NightReaders = {
        ...base,
        github: async resource => {
          if (resource.includes('/attempts/1/jobs')) {
            page += 1;
            return Promise.resolve({
              total_count: 2,
              jobs: [
                page === 1
                  ? jobOf('checks', 'success')
                  : jobOf('unit', 'failure'),
              ],
            });
          }
          return base.github(resource);
        },
      };
      const paging = await problemsOf(paged);
      workspace.remove();
      workspace = new TemporaryWorkspace('prerelease-night');
      deepStrictEqual(
        [paging, page, await problemsOf()],
        [
          [
            'unit ended failure',
            "ci.yml's job acceptance-vscodium isn't in the run",
            "ci.yml's job acceptance-vscodium-containers isn't in the run",
            "ci.yml's job acceptance-vscodium-cli isn't in the run",
            "ci.yml's job ci-gate isn't in the run",
            'the planned part ssh 1/1 has no job in the run',
          ],
          2,
          [
            'the night left no plan of its parts (night-plan)',
            `${partJobName('ssh 1/1')} ended failure`,
          ],
        ],
      );
    });

    it("refuses a night that's no run id, and passes on a GitHub answer without its list", async () => {
      const unset = await problemsOf(readersOf(), '');
      routes.set('/actions/runs/700/attempts/1/jobs', {message: 'Not Found'});
      let thrown = 'no error';
      try {
        await problemsOf();
      } catch (error) {
        thrown = (error as Error).message;
      }
      deepStrictEqual(
        [unset, await problemsOf(readersOf(), '7oo'), thrown],
        [
          ["the night's run is unset, not a run id"],
          ["the night's run is 7oo, not a run id"],
          "GitHub's answer holds no jobs",
        ],
      );
    });
  });
});
