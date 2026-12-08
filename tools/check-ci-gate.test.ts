import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {stringify as stringifyYaml} from 'yaml';
import {
  ciGateProblems,
  dispatchFallbackOf,
  dispatchGroupProblems,
  mergeGroupProblems,
  nightlyProblems,
  poolJobProblems,
  SAME_REPOSITORY_GUARD,
  shardProblems,
} from './check-ci-gate.ts';
import {NIGHTLY_JOBS} from './nightly-jobs.ts';
import {REPOSITORY_ROOT} from './repository.ts';

function workflow(gateNeeds: string): string {
  return `jobs:\n  build:\n    runs-on: x\n  test:\n    runs-on: x\n  ci-gate:\n    needs: ${gateNeeds}\n`;
}

describe('check-ci-gate', () => {
  it('passes when the gate needs every other job', () => {
    deepStrictEqual(ciGateProblems(workflow('[build, test]')), []);
  });

  it('names a job the gate does not need', () => {
    deepStrictEqual(ciGateProblems(workflow('build')), [
      ".github/workflows/ci.yml: ci-gate doesn't need test, so test can fail and the gate still pass",
    ]);
  });

  it('names a need that is no job', () => {
    deepStrictEqual(ciGateProblems(workflow('[build, test, gone]')), [
      '.github/workflows/ci.yml: ci-gate needs gone, which is no job',
    ]);
  });

  it('names a missing gate, and a gate without needs', () => {
    deepStrictEqual(
      [
        ciGateProblems('jobs:\n  build:\n    runs-on: x\n'),
        ciGateProblems(
          'jobs:\n  build:\n    runs-on: x\n  ci-gate:\n    runs-on: x\n',
        ),
      ],
      [
        ['.github/workflows/ci.yml: no ci-gate job'],
        [
          ".github/workflows/ci.yml: ci-gate doesn't need build, so build can fail and the gate still pass",
        ],
      ],
    );
  });

  it("holds for the repository's own ci.yml", () => {
    deepStrictEqual(
      ciGateProblems(
        readFileSync(
          path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'),
          'utf8',
        ),
      ),
      [],
    );
  });

  /** A workflow with one job `pool` whose runs-on is `runsOn`, and the `extra` lines of its body. */
  function poolWorkflow(runsOn: string, extra = ''): string {
    return `jobs:\n  pool:\n    runs-on: ${JSON.stringify(runsOn)}\n${extra}`;
  }
  const labels = `fromJSON(format('["{0}","X64","ephemeral"]', vars.CI_POOL_RUNS_ON))`;
  const guarded = `\${{ vars.CI_POOL_RUNS_ON && ${SAME_REPOSITORY_GUARD} && ${labels} || 'ubuntu-24.04' }}`;

  it('#2219: a pool job with the guard, X64 and ephemeral and no secret passes, as does a job off the pool', () => {
    deepStrictEqual(
      [
        poolJobProblems('w.yml', poolWorkflow(guarded)),
        poolJobProblems(
          'w.yml',
          poolWorkflow(
            'ubuntu-24.04',
            '    env:\n      TOKEN: ${{ secrets.A }}\n',
          ),
        ),
      ],
      [[], []],
    );
  });

  it('#2219: a pool job without the same-repository guard is named', () => {
    deepStrictEqual(
      poolJobProblems(
        'w.yml',
        poolWorkflow(
          `\${{ vars.CI_POOL_RUNS_ON && ${labels} || 'ubuntu-24.04' }}`,
        ),
      ),
      [
        'w.yml: pool can run on the pool, and its runs-on lacks the same-repository guard',
      ],
    );
  });

  it('#2219: a pool job on the checks variable without X64 and ephemeral is named', () => {
    deepStrictEqual(
      poolJobProblems(
        'w.yml',
        poolWorkflow(
          `\${{ vars.CI_CHECKS_RUNS_ON && ${SAME_REPOSITORY_GUARD} && fromJSON(format('["{0}"]', vars.CI_CHECKS_RUNS_ON)) || 'ubuntu-24.04' }}`,
        ),
      ),
      ['w.yml: pool can run on the pool without asking for X64 and ephemeral'],
    );
  });

  it('#2219: a pool job that reads a secret is named', () => {
    deepStrictEqual(
      poolJobProblems(
        'w.yml',
        poolWorkflow(
          guarded,
          '    steps:\n      - run: echo ${{ secrets.A }}\n',
        ),
      ),
      ['w.yml: pool can run on the pool and reads a secret'],
    );
  });

  it('#2219: every workflow of the repository holds, and its ci.yml without the guard names every pool job', () => {
    const folder = path.join(REPOSITORY_ROOT, '.github/workflows');
    const ciText = readFileSync(path.join(folder, 'ci.yml'), 'utf8');
    deepStrictEqual(
      [
        readdirSync(folder)
          .filter(file => file.endsWith('.yml'))
          .flatMap(file =>
            poolJobProblems(
              file,
              readFileSync(path.join(folder, file), 'utf8'),
            ),
          ),
        poolJobProblems(
          'ci.yml',
          ciText.split(SAME_REPOSITORY_GUARD).join('true'),
        ).map(problem => problem.split(' ')[1]),
      ],
      [
        [],
        [
          'changes',
          'vscodium-plan',
          'checks',
          'lint',
          'unit',
          'quality',
          'acceptance-slice-1',
          'acceptance-server',
          'acceptance-host-variants',
          'acceptance-real-server',
          'acceptance-vscodium',
        ],
      ],
    );
  });

  it("tooling-159, #4706: the nightly run holds when each of its jobs runs on the schedule and reads no variable; a variable in an if:, a job the schedule doesn't run (an exclusion, or a cron the condition doesn't name), or a missing job is named", () => {
    /** A workflow on the cron `cron` with every nightly job, each on `condition` but those of `conditions`, less `missing`. */
    function workflowOf(
      cron: string,
      condition: string,
      conditions: Readonly<Record<string, string>> = {},
      missing: readonly string[] = [],
    ): string {
      return stringifyYaml({
        on: {schedule: [{cron}]},
        jobs: Object.fromEntries(
          NIGHTLY_JOBS.filter(name => !missing.includes(name)).map(name => [
            name,
            {if: conditions[name] ?? condition},
          ]),
        ),
      });
    }
    const scheduled = "github.event_name == 'schedule'";
    deepStrictEqual(
      [
        nightlyProblems(workflowOf('43 4 * * *', scheduled)),
        nightlyProblems(
          workflowOf('43 4 * * *', scheduled, {
            'acceptance-vscodium': `${scheduled} && vars.CI_POST_MERGE_VSCODIUM != 'off'`,
          }),
        ),
        nightlyProblems(
          workflowOf('43 4 * * *', scheduled, {
            'acceptance-server':
              "!cancelled() && github.event_name != 'schedule'",
            'acceptance-real-server':
              "inputs.real-server || github.event_name == 'push'",
          }),
        ),
        nightlyProblems(
          workflowOf('43 19 * * *', scheduled, {
            'acceptance-genuine':
              "inputs.genuine || github.event.schedule == '43 4 * * *'",
          }),
        ),
        nightlyProblems(
          workflowOf('43 4 * * *', scheduled, {}, [
            'vscodium-plan',
            'acceptance-slice-1',
          ]),
        ),
        nightlyProblems(stringifyYaml({jobs: {'vscodium-plan': {}}})).length,
        nightlyProblems(
          readFileSync(
            path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
            'utf8',
          ),
        ),
      ],
      [
        [],
        [
          ".github/workflows/ci.yml: acceptance-vscodium's if: reads a repository variable, which could turn the nightly run off",
        ],
        [
          ".github/workflows/ci.yml: acceptance-server doesn't run on the schedule, so the nightly run leaves its rows out",
          ".github/workflows/ci.yml: acceptance-real-server doesn't run on the schedule, so the nightly run leaves its rows out",
        ],
        [
          ".github/workflows/ci.yml: acceptance-genuine doesn't run on the schedule, so the nightly run leaves its rows out",
        ],
        [
          '.github/workflows/ci.yml: no vscodium-plan job, which the nightly run needs',
          '.github/workflows/ci.yml: no acceptance-slice-1 job, which the nightly run needs',
        ],
        NIGHTLY_JOBS.length,
        [],
      ],
    );
  });

  it("tooling-159: a dispatch's fallback is the group expression's last top-level || operand, the text when there is no expression", () => {
    deepStrictEqual(
      [
        dispatchFallbackOf(
          "${{ github.event_name == 'schedule' && 'a' || (github.event_name == 'push' && format('b-{0}', github.ref)) || format('c-{0}', github.run_id) }}-${{ matrix.part.name }}",
        ),
        dispatchFallbackOf("${{ 'x || y' }}"),
        dispatchFallbackOf('fixed-group'),
      ],
      ["format('c-{0}', github.run_id)", "'x || y'", 'fixed-group'],
    );
  });

  it("tooling-159: the launch jobs' groups name the run in the dispatch fallback; a group of the part alone, or with the run only in the push branch, is named", () => {
    function jobsWith(group: string): string {
      return `jobs:\n  acceptance-vscodium:\n    concurrency:\n      group: "${group}"\n  acceptance-vscodium-containers:\n    concurrency:\n      group: "\${{ format('x-{0}', github.run_id) }}"\n  acceptance-vscodium-cli:\n    concurrency:\n      group: "\${{ format('z-{0}', github.run_id) }}"\n  acceptance-genuine:\n    concurrency:\n      group: "\${{ format('y-{0}', github.run_id) }}"\n`;
    }
    const problem =
      ".github/workflows/ci.yml: acceptance-vscodium's concurrency group doesn't name the run for a dispatch, so one dispatch can replace another's pending job";
    deepStrictEqual(
      [
        dispatchGroupProblems(
          jobsWith(
            "${{ github.event_name == 'push' && 'main' || format('run-{0}', github.run_id) }}-a",
          ),
        ),
        dispatchGroupProblems(
          jobsWith('acceptance-vscodium-${{ matrix.part.name }}'),
        ),
        dispatchGroupProblems(
          jobsWith(
            "${{ github.event_name == 'push' && format('v-{0}', github.run_id) || 'acceptance-vscodium' }}-a",
          ),
        ),
        dispatchGroupProblems(
          readFileSync(
            path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
            'utf8',
          ),
        ),
      ],
      [[], [problem], [problem], []],
    );
  });
  it("#4706: a sharded job's matrix holds exactly the shards 1 to the count its name and steps name, and they name one count", () => {
    /** A workflow whose job `lint` is named `name`, has the matrix `matrix` (none when empty) and runs `run`. */
    function shardedWorkflow(
      name: string,
      matrix: string,
      run: string,
    ): string {
      const strategy =
        matrix === ''
          ? ''
          : `    strategy:\n      matrix:\n        shard: ${matrix}\n`;
      return `jobs:\n  lint:\n    name: ${name}\n${strategy}    steps:\n      - uses: actions/checkout@x\n      - run: ${run}\n  other:\n    steps:\n      - run: pnpm check\n  bare:\n    runs-on: x\n`;
    }
    const sharded = 'lint ${{ matrix.shard }}/3';
    const command = 'pnpm lint:shard --shard ${{ matrix.shard }}/3';
    deepStrictEqual(
      [
        shardProblems(shardedWorkflow(sharded, '[1, 2, 3]', command)),
        shardProblems(shardedWorkflow('lint', '[1, 2, 3]', command)),
        shardProblems(shardedWorkflow(sharded, '[1, 3]', command)),
        shardProblems(shardedWorkflow(sharded, '', command)),
        shardProblems(
          shardedWorkflow(
            sharded,
            '[1, 2]',
            'pnpm x --shard ${{ matrix.shard }}/2',
          ),
        ),
        shardProblems('{}'),
        shardProblems(
          readFileSync(
            path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
            'utf8',
          ),
        ),
      ],
      [
        [],
        [],
        [
          ".github/workflows/ci.yml: lint runs 3 shards, and its matrix's shards are [1,3], not 1 to 3, so a shard's files can go unchecked",
        ],
        [
          ".github/workflows/ci.yml: lint runs 3 shards, and its matrix's shards are null, not 1 to 3, so a shard's files can go unchecked",
        ],
        ['.github/workflows/ci.yml: lint names the shard counts 3 and 2'],
        [],
        [],
      ],
    );
  });

  it("#4718: a merge queue's group runs the short set as a same-repository pull request does; each mutation is named", () => {
    const ciText = [
      'on:',
      '  pull_request:',
      '  merge_group:',
      '    types: [checks_requested]',
      'concurrency:',
      '  group: g',
      "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
      'jobs:',
      '  changes:',
      "    if: (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository) || github.event_name == 'merge_group'",
      '    steps:',
      '      - id: diff',
      '        env:',
      '          GROUP_BASE: ${{ github.event.merge_group.base_sha }}',
      '  quality:',
      "    if: (github.event_name != 'pull_request' && github.event_name != 'merge_group') || ((github.event_name == 'merge_group' || github.event.pull_request.head.repo.full_name == github.repository) && needs.changes.outputs.docs-only != 'true')",
      '  nightly:',
      '    if: false',
      '  ci-gate:',
      '    if: always()',
      '  build:',
      '    runs-on: x',
      '',
    ].join('\n');
    const launchesText = [
      'jobs:',
      '  select:',
      '    steps:',
      '      - id: select',
      '        env:',
      '          BASE: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}',
      '          HEAD: ${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}',
      '',
    ].join('\n');
    /** The problems once `original` becomes `replacement` in the file `file`. */
    function mutated(
      file: string,
      original: string,
      replacement: string,
    ): string[] {
      const texts: Record<string, string> = {
        'ci.yml': ciText,
        'acceptance-launches.yml': launchesText,
      };
      texts[file] = String(texts[file]).replace(original, replacement);
      return mergeGroupProblems(texts);
    }
    const ciFile = '.github/workflows/ci.yml';
    deepStrictEqual(
      [
        mutated('ci.yml', '', ''),
        mutated(
          'ci.yml',
          '  merge_group:\n    types: [checks_requested]\n',
          '',
        ),
        mutated('ci.yml', 'checks_requested', 'destroyed'),
        mutated('ci.yml', 'always()', "github.event_name == 'pull_request'"),
        mutated('ci.yml', ") || github.event_name == 'merge_group'", ')'),
        mutated('ci.yml', "github.event_name == 'merge_group' ||", ''),
        mutated(
          'ci.yml',
          '    if: false',
          "    if: github.event_name == 'merge_group'",
        ),
        mutated('ci.yml', "${{ github.event_name == 'pull_request' }}", 'true'),
        mutated(
          'ci.yml',
          '    runs-on: x',
          '    concurrency:\n      cancel-in-progress: true',
        ),
        mutated(
          'ci.yml',
          'GROUP_BASE: ${{ github.event.merge_group.base_sha }}',
          'GROUP_BASE: HEAD^1',
        ),
        mutated(
          'acceptance-launches.yml',
          ' || github.event.merge_group.base_sha',
          '',
        ),
        mutated(
          'acceptance-launches.yml',
          '      - id: select',
          '      - id: other',
        ),
      ],
      [
        [],
        [
          `${ciFile}: no merge_group trigger for checks_requested, so a merge queue's group runs no CI and ci-gate never reports on it`,
        ],
        [
          `${ciFile}: no merge_group trigger for checks_requested, so a merge queue's group runs no CI and ci-gate never reports on it`,
        ],
        [
          `${ciFile}: ci-gate runs on a same-repository pull request (docs-only false) but is skipped on a merge queue's group`,
          `${ciFile}: ci-gate runs on a same-repository pull request (docs-only true) but is skipped on a merge queue's group`,
        ],
        [
          `${ciFile}: changes runs on a same-repository pull request (docs-only false) but is skipped on a merge queue's group`,
          `${ciFile}: changes runs on a same-repository pull request (docs-only true) but is skipped on a merge queue's group`,
        ],
        [
          `${ciFile}: quality runs on a same-repository pull request (docs-only false) but is skipped on a merge queue's group`,
        ],
        [
          `${ciFile}: nightly is skipped on a same-repository pull request (docs-only false) but runs on a merge queue's group`,
          `${ciFile}: nightly is skipped on a same-repository pull request (docs-only true) but runs on a merge queue's group`,
        ],
        [
          `${ciFile}: the workflow's concurrency cancels a merge queue's group in progress`,
        ],
        [
          `${ciFile}: build's concurrency cancels a merge queue's group in progress`,
        ],
        [
          `${ciFile}: changes's step diff doesn't diff a pull request's or a merge queue's group's own commits (GROUP_BASE)`,
        ],
        [
          ".github/workflows/acceptance-launches.yml: select's step select doesn't diff a pull request's or a merge queue's group's own commits (BASE)",
        ],
        [
          ".github/workflows/acceptance-launches.yml: select's step select doesn't diff a pull request's or a merge queue's group's own commits (BASE)",
          ".github/workflows/acceptance-launches.yml: select's step select doesn't diff a pull request's or a merge queue's group's own commits (HEAD)",
        ],
      ],
    );
  });

  it("#4718: the repository's own workflows run the short set on a merge queue's group, and a missing file is no trigger", () => {
    /** The text of a workflow of the repository. */
    function workflowText(file: string): string {
      return readFileSync(
        path.join(REPOSITORY_ROOT, '.github', 'workflows', file),
        'utf8',
      );
    }
    deepStrictEqual(
      [
        mergeGroupProblems({
          'ci.yml': workflowText('ci.yml'),
          'acceptance-launches.yml': workflowText('acceptance-launches.yml'),
        }),
        mergeGroupProblems({}).length,
      ],
      [[], 4],
    );
  });
});
