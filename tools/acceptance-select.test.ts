/**
 * @fileoverview acceptance-select: the launches of the VSCodium run a change can reach.
 */

import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {type Launch, launchesOf} from './acceptance-launches.ts';
import {
  heldTogether,
  PARTS_TABLE,
  type PartsTable,
  partsOfTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {
  FILE_PART_MINUTES,
  FILE_PARTS,
  harnessReach,
  harnessReachLines,
  launchesInput,
  measuredChange,
  narrowedParts,
  planOfChange,
  RELEASE_TOOLING,
  selectedParts,
  selectLaunches,
  selectRequestOf,
  SMOKE_PART,
} from './acceptance-select.ts';
import {
  measuredPaths,
  type SourceGraph,
  sourcesNaming,
} from './acceptance-reach.ts';
import {chosenLaunches} from './acceptance.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A launch table of each kind the selector reads: runner and plain launches, with and without extensions. */
const LAUNCHES: Launch[] = [
  {label: 'local', runner: 'runner', suite: 'suite-local'},
  {label: 'remote', runner: 'runner-remote', suite: 'suite-remote'},
  {
    label: 'explorer-one',
    kind: 'plain',
    suite: 'suite-explorer',
    withExtensions: ['remote-oss.remote-explorer'],
  },
  {label: 'trust-one', kind: 'plain', suite: 'suite-trust'},
  {label: 'windows', kind: 'plain', suite: 'windows'},
  {
    label: 'containers-one',
    kind: 'plain',
    suite: 'suite-containers',
    withExtensions: ['remote-oss.remote-containers'],
  },
  {
    label: 'containers-two',
    kind: 'plain',
    suite: 'suite-containers',
    withExtensions: ['remote-oss.remote-containers'],
  },
  {
    label: 'containers-three',
    kind: 'plain',
    suite: 'suite-containers',
    withExtensions: ['remote-oss.remote-containers'],
  },
];
const EVERY = LAUNCHES.map(launch => launch.label);

/** The selection of `changed` from `launches`, with its packages' paths measured in the repository. */
function selectionOf(
  changed: readonly string[],
  launches: readonly Launch[] = LAUNCHES,
): ReturnType<typeof selectLaunches> {
  return selectLaunches(
    changed,
    launches,
    measuredPaths(changed, 'HEAD', launches, REPOSITORY_ROOT),
  );
}

/** The labels a list of changed paths selects from the fixture table. */
function labelsFor(...changed: string[]): string[] {
  return selectionOf(changed).labels;
}

describe('acceptance-select', () => {
  it('a Dev Containers change reaches the containers launches only, as its package is measured; unmeasured, every launch', () => {
    deepStrictEqual(
      [
        labelsFor('packages/remote-containers/src/extension.ts'),
        selectLaunches(
          ['packages/remote-containers/src/extension.ts'],
          LAUNCHES,
        ).labels,
      ],
      [['containers-one', 'containers-two', 'containers-three'], EVERY],
    );
  });

  it('a Remote Explorer change reaches the explorer launches only', () => {
    deepStrictEqual(labelsFor('packages/remote-explorer/src/view.ts'), [
      'explorer-one',
    ]);
  });

  it("a suite's own test reaches the launches of that suite", () => {
    deepStrictEqual(labelsFor('tests/acceptance/suite-trust/x.test.ts'), [
      'trust-one',
    ]);
  });

  it("coverage-25c: the explorer-trust, explorer-home and explorer-rows suites' tests select their own launches in the real table", () => {
    deepStrictEqual(
      selectLaunches(
        [
          'tests/acceptance/explorer-home/home-files.test.ts',
          'tests/acceptance/explorer-rows/refresh.test.ts',
          'tests/acceptance/explorer-trust/restricted.test.ts',
        ],
        launchesOf(REPOSITORY_ROOT),
      ).labels,
      ['explorer-trust', 'explorer-home', 'explorer-rows'],
    );
  });

  it('a containers test change reaches the containers launches only, one suite selecting them all', () => {
    deepStrictEqual(
      labelsFor('tests/acceptance/suite-containers/gate/rows.test.ts'),
      ['containers-one', 'containers-two', 'containers-three'],
    );
  });

  it('a suite run in parts by its files: a test reaches the parts that list it, and every part when none does', () => {
    const parts: Launch[] = [
      {
        label: 'part-a',
        kind: 'plain',
        suite: 'suite-parts',
        files: ['alpha.test.ts'],
      },
      {
        label: 'part-b',
        kind: 'plain',
        suite: 'suite-parts',
        files: ['beta.test.ts'],
      },
    ];
    deepStrictEqual(
      [
        'tests/acceptance/suite-parts/alpha.test.ts',
        'tests/acceptance/suite-parts/nested/beta.test.ts',
        'tests/acceptance/suite-parts/gamma.test.ts',
      ].map(changed => selectLaunches([changed], parts).labels),
      [['part-a'], ['part-b'], ['part-a', 'part-b']],
    );
  });

  it('a launch of the suite that runs all its files is reached by every test of it, beside the part that lists the test', () => {
    const launches: Launch[] = [
      {
        label: 'part-a',
        kind: 'plain',
        suite: 'suite-parts',
        files: ['alpha.test.ts'],
      },
      {label: 'whole', kind: 'plain', suite: 'suite-parts'},
      {label: 'runner-whole', runner: 'runner', suite: 'suite-parts'},
    ];
    deepStrictEqual(
      [
        'tests/acceptance/suite-parts/alpha.test.ts',
        'tests/acceptance/suite-parts/gamma.test.ts',
      ].map(changed => selectLaunches([changed], launches).labels),
      [
        ['part-a', 'whole', 'runner-whole'],
        ['whole', 'runner-whole'],
      ],
    );
  });

  it("the containers suite's two parts in the real table: a test of either part selects that part alone", () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [
        'tests/acceptance/containers/attach-command.test.ts',
        'tests/acceptance/containers/reuse.test.ts',
      ].map(changed => selectLaunches([changed], launches).labels),
      [['containers-a'], ['containers-b']],
    );
  });

  it('a helper in a suite folder (the shared windows harness) reaches every launch', () => {
    deepStrictEqual(labelsFor('tests/acceptance/windows/renderer.ts'), EVERY);
  });

  it('the reason names the helper that selected every launch', () => {
    deepStrictEqual(
      selectLaunches(['tests/acceptance/windows/renderer.ts'], LAUNCHES)
        .reasons,
      EVERY.map(label => `${label}: tests/acceptance/windows/renderer.ts`),
    );
  });

  it("documentation, unit tests and the selection's own modules reach no launch", () => {
    deepStrictEqual(
      labelsFor(
        'docs/architecture/x.md',
        'README.md',
        'packages/remote-containers/test/unit/a.test.ts',
        'tools/build.test.ts',
        'tools/acceptance-select.ts',
        'tools/acceptance-reach.ts',
        'tools/acceptance-plan.ts',
      ),
      [],
    );
  });

  it('#4692: a change to the host-script scope or its check alone reaches no launch, and no launch source names them', () => {
    deepStrictEqual(
      [
        labelsFor('tools/host-script-scope.json'),
        labelsFor('tools/check-host-script-scope.ts'),
        sourcesNaming(REPOSITORY_ROOT, 'host-script-scope.json'),
        sourcesNaming(REPOSITORY_ROOT, 'check-host-script-scope'),
      ],
      [[], [], [], []],
    );
  });

  it('a tool outside the table, and acceptance folders no launch has as its suite, reach every launch', () => {
    deepStrictEqual(
      [
        labelsFor('tools/command-runner.ts'),
        labelsFor('tests/acceptance/host/Dockerfile'),
        labelsFor('tests/acceptance/window-agent/extension.ts'),
      ],
      [EVERY, EVERY, EVERY],
    );
  });

  it('a change to two packages reaches the union, in the run order', () => {
    deepStrictEqual(
      labelsFor(
        'packages/remote-containers/src/a.ts',
        'packages/remote-explorer/src/b.ts',
      ),
      ['explorer-one', 'containers-one', 'containers-two', 'containers-three'],
    );
  });

  it('a path the table does not name, with others, reaches every launch', () => {
    deepStrictEqual(
      labelsFor('packages/remote-containers/src/a.ts', 'tools/build.ts'),
      EVERY,
    );
  });

  it('a new containers launch is selected by its own fields, with no edit to the selector', () => {
    const more: Launch[] = [
      ...LAUNCHES,
      {
        label: 'containers-new',
        kind: 'plain',
        suite: 'suite-new',
        withExtensions: ['remote-oss.remote-containers'],
      },
    ];
    deepStrictEqual(
      selectionOf(['packages/remote-containers/src/a.ts'], more).labels,
      [
        'containers-one',
        'containers-two',
        'containers-three',
        'containers-new',
      ],
    );
  });

  it('names, per selected launch, the changed path that selected it', () => {
    deepStrictEqual(
      selectionOf(['packages/remote-containers/src/a.ts']).reasons,
      [
        'containers-one: packages/remote-containers/src/a.ts',
        'containers-two: packages/remote-containers/src/a.ts',
        'containers-three: packages/remote-containers/src/a.ts',
      ],
    );
  });

  it('gives the dispatch input none, all, or the labels joined by commas', () => {
    deepStrictEqual(
      [
        launchesInput(selectLaunches(['docs/a.md'], LAUNCHES), LAUNCHES),
        launchesInput(selectLaunches(['tools/build.ts'], LAUNCHES), LAUNCHES),
        launchesInput(
          selectionOf(['packages/remote-containers/src/a.ts']),
          LAUNCHES,
        ),
      ],
      ['none', 'all', 'containers-one,containers-two,containers-three'],
    );
  });

  it('an empty change reaches no launch', () => {
    strictEqual(labelsFor().length, 0);
  });
});

describe('acceptance-select: the parts of a test-only change (card tooling-159)', () => {
  /** A table with a suite run in two parts by its files, a suite run whole, and a runner launch. */
  const TABLE: Launch[] = [
    {label: 'local', runner: 'runner', suite: 'suite-local'},
    {
      label: 'big-a',
      kind: 'plain',
      suite: 'big',
      files: ['a.test.ts', 'b.test.ts'],
      partOf: 'big',
    },
    {
      label: 'big-b',
      kind: 'plain',
      suite: 'big',
      files: ['c.test.ts'],
      partOf: 'big',
    },
    {label: 'whole', kind: 'plain', suite: 'whole'},
  ];
  /** The parts of `changed` over the table, every file existing. */
  function partsFor(...changed: string[]) {
    return narrowedParts(changed, TABLE, () => true);
  }
  /** A file part of `launches`. */
  function filePart(launches: string) {
    return {name: launches, launches, minutes: FILE_PART_MINUTES};
  }

  it('tooling-159: each changed test file runs alone in the part that lists it, or in its whole-suite launch, then the smoke part', () => {
    deepStrictEqual(
      partsFor(
        'tests/acceptance/big/c.test.ts',
        'tests/acceptance/big/a.test.ts',
        'tests/acceptance/whole/w.test.ts',
      ),
      [
        filePart('big-b:c.test.ts'),
        filePart('big-a:a.test.ts'),
        filePart('whole:w.test.ts'),
        SMOKE_PART,
      ],
    );
  });

  it('tooling-159: documentation and unit tests beside the test files run nothing more, and alone they run nothing', () => {
    deepStrictEqual(
      [
        partsFor(
          'docs/architecture/catalogue/coverage-containers-r2.tsv',
          'packages/remote-ssh/test/unit/hint-recorder.test.ts',
          'tests/acceptance/whole/w.test.ts',
        ),
        partsFor('docs/notes.md'),
      ],
      [[filePart('whole:w.test.ts'), SMOKE_PART], []],
    );
  });

  it('tooling-159: a removed test file runs nowhere, and a change that only removes test files runs the smoke part alone', () => {
    deepStrictEqual(
      [
        narrowedParts(
          [
            'tests/acceptance/big/a.test.ts',
            'tests/acceptance/whole/w.test.ts',
          ],
          TABLE,
          file => file !== 'tests/acceptance/big/a.test.ts',
        ),
        narrowedParts(['tests/acceptance/big/a.test.ts'], TABLE, () => false),
      ],
      [[filePart('whole:w.test.ts'), SMOKE_PART], [SMOKE_PART]],
    );
  });

  it('tooling-159: product code, harness files, a nested test, a runner suite and a test no part lists keep the whole selection', () => {
    deepStrictEqual(
      [
        'packages/remote-containers/src/extension.ts',
        'tests/acceptance/windows/renderer.ts',
        'tests/acceptance/big/nested/d.test.ts',
        'tests/acceptance/suite-local/one.test.ts',
        'tests/acceptance/big/new.test.ts',
        'tests/acceptance/nosuite/x.test.ts',
        'tools/acceptance-launches.ts',
      ].map(file => partsFor('tests/acceptance/whole/w.test.ts', file)),
      [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('tooling-159: past the file-part limit, each launch runs its changed files as one part', () => {
    const files = [...Array(FILE_PARTS + 1).keys()].map(
      index => `tests/acceptance/whole/w${String(index)}.test.ts`,
    );
    deepStrictEqual(partsFor(...files, 'tests/acceptance/big/c.test.ts'), [
      filePart(`whole:${files.map(file => path.basename(file)).join('+')}`),
      filePart('big-b:c.test.ts'),
      SMOKE_PART,
    ]);
  });

  it('tooling-159: the plan of a test-only change is its narrowed parts; with the full label, or for any other change, every table part that makes a reached launch', () => {
    const tableParts = [
      {name: 'ssh 1/1', launches: 'local', minutes: 30},
      {name: 'big 1/2', launches: 'big-a:a.test.ts', minutes: 30},
      {name: 'big 2/2', launches: 'big-a:b.test.ts,big-b,whole', minutes: 40},
    ];
    const testOnly = ['tests/acceptance/whole/w.test.ts'];
    const product = [...testOnly, 'tools/acceptance-launches.ts'];
    deepStrictEqual(
      [
        planOfChange(testOnly, TABLE, tableParts, false, () => true),
        planOfChange(testOnly, TABLE, tableParts, true, () => true),
        planOfChange(product, TABLE, tableParts, false, () => true),
        planOfChange(['docs/a.md'], TABLE, tableParts, true, () => true),
      ],
      [
        {parts: [filePart('whole:w.test.ts'), SMOKE_PART]},
        {parts: [tableParts[2]]},
        {parts: tableParts},
        {parts: []},
      ],
    );
  });

  it('tooling-159: a narrowed file of a launch that runs only with others runs in the table part of that launch, and the smoke part beside it', () => {
    const tableParts = [
      {name: 'ssh 1/2', launches: 'local,whole', minutes: 30},
      {name: 'ssh 2/2', launches: 'big-a,big-b', minutes: 30},
    ];
    deepStrictEqual(
      [
        planOfChange(
          ['tests/acceptance/whole/w.test.ts'],
          TABLE,
          tableParts,
          false,
          () => true,
          new Map(),
          launch => launch.label === 'whole',
        ),
        planOfChange(
          ['tests/acceptance/big/a.test.ts'],
          TABLE,
          tableParts,
          false,
          () => true,
          new Map(),
          launch => launch.label === 'whole',
        ),
      ],
      [
        {parts: [tableParts[0], SMOKE_PART]},
        {parts: [filePart('big-a:a.test.ts'), SMOKE_PART]},
      ],
    );
  });

  it("tooling-159: in the repository's table a change to socket's test plans the part that runs terminal before socket", () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const plan = planOfChange(
      ['tests/acceptance/suite-socket/socket-mode.test.ts'],
      launches,
      partsOfTable(launches, table, suiteFilesIn(REPOSITORY_ROOT)),
      false,
      () => true,
      new Map(),
      heldTogether(table),
    );
    const labels = plan.parts.map(part => part.launches.split(','));
    deepStrictEqual(
      labels.map(
        entries =>
          entries.includes('terminal') &&
          entries.indexOf('terminal') < entries.indexOf('socket'),
      ),
      [true],
    );
  });

  it('tooling-159: a table part that names no launch stops the plan, naming the part', () => {
    throws(
      () =>
        selectedParts({labels: ['local'], reasons: []}, TABLE, [
          {name: 'gone 1/1', launches: 'gone', minutes: 30},
        ]),
      /the part gone 1\/1: unknown launch label\(s\): gone/,
    );
  });

  it("tooling-159: the smoke part's entries name launches and a file of the repository's table", () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const chosen = chosenLaunches(launches, SMOKE_PART.launches.split(','));
    deepStrictEqual(
      typeof chosen === 'string'
        ? chosen
        : chosen.map(launch => [
            launch.label,
            launch.kind === 'plain' ? launch.files : undefined,
          ]),
      [
        ['local', undefined],
        ['remote', undefined],
        ['containers-shutdown', ['reopen-locally-lines.test.ts']],
      ],
    );
  });
});

describe('acceptance-select: the measured reach (card tooling-169)', () => {
  it('tooling-169: a path whose reach is measured reaches those launches, not every launch', () => {
    deepStrictEqual(
      [
        selectLaunches(['tools/acceptance-launches.ts'], LAUNCHES).labels,
        selectLaunches(
          ['tools/acceptance-launches.ts'],
          LAUNCHES,
          new Map([['tools/acceptance-launches.ts', ['windows']]]),
        ).labels,
      ],
      [EVERY, ['windows']],
    );
  });

  it('tooling-169: a change with no changed path measures nothing', async () => {
    deepStrictEqual(await measuredChange('HEAD', 'HEAD', LAUNCHES), {
      changed: [],
      measured: new Map(),
    });
  });

  it('the arguments: each list that is not the usage asks for nothing, and the lists of the usage ask for the commits, the pull request and every part', () => {
    deepStrictEqual(
      [
        [],
        ['--full', '--base', 'HEAD', '--head', 'HEAD'],
        ['--head', 'HEAD', 'x', 'y'],
        ['--base', 'HEAD', 'x', 'y'],
        ['x', '--head', 'HEAD', '--base'],
        ['--base', 'HEAD', 'x', '--head'],
        ['--base', 'one', '--head', 'two', '--harness-reach', '--pull-request'],
        ['--base', 'one', '--head', 'two'],
        ['--head', 'two', '--base', 'one', '--pull-request'],
        ['--base', 'one', '--head', 'two', '--pull-request', '--full'],
        ['--base', 'one', '--head', 'two', '--harness-reach'],
      ].map(selectRequestOf),
      [
        ...Array.from({length: 7}, () => undefined),
        {
          base: 'one',
          head: 'two',
          forPullRequest: false,
          full: false,
          harness: false,
        },
        {
          base: 'one',
          head: 'two',
          forPullRequest: true,
          full: false,
          harness: false,
        },
        {
          base: 'one',
          head: 'two',
          forPullRequest: true,
          full: true,
          harness: false,
        },
        {
          base: 'one',
          head: 'two',
          forPullRequest: false,
          full: false,
          harness: true,
        },
      ],
    );
  });

  it('the program: a wrong argument list prints its usage and exits 2, and a change of a pull request prints its plan', () => {
    /** The exit status, the first line of stderr and stdout of the program run with `commandArguments`. */
    function outcomeOf(commandArguments: readonly string[]) {
      const result = spawnSync(
        'node',
        ['tools/acceptance-select.ts', ...commandArguments],
        {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
      );
      return [result.status, result.stderr.split('\n')[0], result.stdout];
    }
    const usage =
      'usage: node tools/acceptance-select.ts --base <sha> --head <sha> [--pull-request [--full] | --harness-reach]';
    deepStrictEqual(
      [
        [],
        ['--base', 'HEAD', '--head', 'HEAD', '--pull-request'],
        ['--base', 'HEAD', '--head', 'HEAD', '--harness-reach'],
      ].map(outcomeOf),
      [
        [2, usage, ''],
        [0, '', '{"parts":[]}\n'],
        [0, '', 'launches=none\n'],
      ],
    );
  });
});

describe("acceptance-select: a harness change's reach by the import graph (#4692)", () => {
  /** A graph whose sources import, per stem, the sources listed. */
  function graphOf(importers: Record<string, string[]>): SourceGraph {
    return {
      dependents: new Map(),
      users: new Map(),
      importers: new Map(
        Object.entries(importers).map(([stem, sources]) => [
          stem,
          new Set(sources),
        ]),
      ),
      acceptanceByName: false,
    };
  }
  const GRAPH = graphOf({
    'tests/acceptance/windows/trust-helper': [
      'tests/acceptance/suite-trust/a.test.ts',
    ],
    'tests/acceptance/windows/tooled': ['tools/run.ts'],
    'tests/acceptance/windows/named': [
      'tests/acceptance/suite-trust/a.test.ts',
    ],
    'tests/acceptance/windows/stem': ['tests/acceptance/suite-trust/a.test.ts'],
  });
  /** The reach of `changed` with GRAPH, `tools/build.ts` naming `named.ts`, and `stem` without its extension. */
  function reachOf(...changed: string[]) {
    return harnessReach(changed, LAUNCHES, new Map(), GRAPH, name =>
      name === 'named.ts' || name === 'stem' ? ['tools/build.ts'] : [],
    ).map(({labels, reason}) => [labels, reason]);
  }

  it("#4692: a new harness module imported by one suite's test reaches that suite's launches", () => {
    deepStrictEqual(reachOf('tests/acceptance/windows/trust-helper.ts'), [
      [['trust-one'], 'the import graph'],
    ]);
  });

  it('#4692: a module with an importer outside the acceptance tests, or with none, reaches every launch, unplaced', () => {
    const unplaced =
      'unplaced: an importer outside tests/acceptance, no importer, or the acceptance package imported by its name';
    deepStrictEqual(
      reachOf(
        'tests/acceptance/windows/tooled.ts',
        'tests/acceptance/windows/orphan.ts',
      ),
      [
        [undefined, unplaced],
        [undefined, unplaced],
      ],
    );
  });

  it('#4692: a module a source names as a string, with or without its extension, reaches every launch', () => {
    deepStrictEqual(
      reachOf(
        'tests/acceptance/windows/named.ts',
        'tests/acceptance/windows/stem.ts',
      ),
      [
        [undefined, 'named as a string by tools/build.ts'],
        [undefined, 'named as a string by tools/build.ts'],
      ],
    );
  });

  it('#4692: renderer.ts, harness.ts, the walk, the runner, a workflow and release tooling reach every launch', () => {
    deepStrictEqual(
      reachOf(
        'tests/acceptance/windows/renderer.ts',
        'tests/acceptance/windows/harness.ts',
        'tools/acceptance-reach.ts',
        'tools/acceptance.ts',
        '.github/workflows/ci.yml',
        'tools/release-tag.ts',
        'tools/publish/package.json',
        'tools/publish-proof.ts',
        'tools/tag-scope.ts',
      ),
      [
        ...Array.from({length: 4}, () => [undefined, 'the walk or the runner']),
        [undefined, 'a workflow'],
        ...Array.from({length: 4}, () => [undefined, 'release tooling']),
      ],
    );
  });

  it('#4692: every path under tools/ that CODEOWNERS names is release tooling', () => {
    const owned = readFileSync(
      path.join(REPOSITORY_ROOT, '.github', 'CODEOWNERS'),
      'utf8',
    )
      .split('\n')
      .map(line => line.split(/\s+/)[0] ?? '')
      .filter(pattern => pattern.startsWith('tools/'))
      .map(pattern =>
        pattern.replace('**', 'sample.ts').replace('*', '-sample'),
      );
    deepStrictEqual(
      {
        named: owned.length > 0,
        outside: owned.filter(
          sample => !RELEASE_TOOLING.some(pattern => pattern.test(sample)),
        ),
      },
      {named: true, outside: []},
    );
  });

  it("#4692: any other path keeps the selector's reach: a suite's test its launches, a unit test none, a tool every launch", () => {
    deepStrictEqual(
      reachOf(
        'tests/acceptance/suite-trust/b.test.ts',
        'tools/acceptance-select.test.ts',
        'tools/build.ts',
        'tests/acceptance/no-launch/c.test.ts',
      ),
      [
        [['trust-one'], "the selector's plan"],
        [[], "the selector's plan"],
        [undefined, 'the selector sends it to every launch'],
        [undefined, 'the selector sends it to every launch'],
      ],
    );
  });

  it("#4692: a workspace whose graph can't be read leaves every harness module at every launch", () => {
    deepStrictEqual(
      harnessReach(
        ['tests/acceptance/windows/trust-helper.ts'],
        LAUNCHES,
        new Map(),
        undefined,
        () => [],
      ).map(({labels, reason}) => [labels, reason]),
      [[undefined, "the workspace's graph can't be read"]],
    );
  });

  it('#4692: the lines name each path, its reach and reason, then the launches input of the union in the run order', () => {
    deepStrictEqual(
      [
        harnessReachLines(
          [
            {file: 'b.ts', labels: ['trust-one'], reason: 'the import graph'},
            {file: 'a.md', labels: [], reason: "the selector's plan"},
            {
              file: 'c.ts',
              labels: ['remote', 'local'],
              reason: 'the import graph',
            },
          ],
          LAUNCHES,
        ),
        harnessReachLines(
          [{file: 'd.ts', labels: undefined, reason: 'a workflow'}],
          LAUNCHES,
        ),
        harnessReachLines([], LAUNCHES),
      ],
      [
        [
          'b.ts: trust-one (the import graph)',
          "a.md: no launch (the selector's plan)",
          'c.ts: remote,local (the import graph)',
          'launches=local,remote,trust-one',
        ],
        ['d.ts: every launch (a workflow)', 'launches=all'],
        ['launches=none'],
      ],
    );
  });
});
