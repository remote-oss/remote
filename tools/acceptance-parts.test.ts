/**
 * @fileoverview acceptance-parts: the parts of a VSCodium run from the measured minutes.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {hostlessRun} from './acceptance-hostless.ts';
import {type Launch, launchesOf} from './acceptance-launches.ts';
import {
  heldTogether,
  hostlessGroupProblem,
  limitOf,
  PARTS_TABLE,
  type PartsTable,
  PLATFORM_TARGET_MINUTES,
  PLATFORM_TARGET_RANGE,
  partsOfTable,
  platformGroupsOf,
  platformTargetOf,
  refreshedTable,
  suiteFilesIn,
  UNMEASURED_FILE_MINUTES,
  UNMEASURED_LAUNCH_MINUTES,
} from './acceptance-parts.ts';
import {chosenLaunches} from './acceptance.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A table of each kind: runner launches, a plain launch with files, a containers launch, and a genuine one. */
const LAUNCHES: Launch[] = [
  {label: 'local', runner: 'runner', suite: 'suite-local'},
  {label: 'second', runner: 'runner-remote', suite: 'suite-second'},
  {label: 'long', kind: 'plain', suite: 'long'},
  {
    label: 'boxes',
    kind: 'plain',
    suite: 'boxes',
    withExtensions: ['remote-oss.remote-containers'],
    files: ['b1.test.ts', 'b2.test.ts'],
  },
  {label: 'genuine', kind: 'plain', suite: 'genuine', client: 'vscode'},
];

/** The files of the fixture suites on no disk. */
function suiteFiles(suite: string): string[] {
  return suite === 'long'
    ? ['l1.test.ts', 'l2.test.ts', 'l3.test.ts', 'l4.test.ts', 'new.test.ts']
    : [];
}

/**
 * The table's entries that no run can match: a label no launch has, or a file that its plain launch does not run. A
 * split or a rename leaves one behind, its minutes then count for nothing, and the new files count as unmeasured. It
 * is a row's helper, not the tool's, so that a change to it reaches no launch.
 */
function staleEntriesOf(
  table: PartsTable,
  launches: readonly Launch[],
  suiteFiles: (suite: string) => string[],
): string[] {
  const byLabel = new Map(launches.map(launch => [launch.label, launch]));
  return Object.entries(table.minutes).flatMap(([label, measured]) => {
    const launch = byLabel.get(label);
    if (launch === undefined) {
      return [`${label}: no launch has this label`];
    }
    if (typeof measured !== 'object' || launch.kind !== 'plain') {
      return [];
    }
    const files = new Set(launch.files ?? suiteFiles(launch.suite));
    return Object.keys(measured)
      .filter(file => !files.has(file))
      .map(file => `${label}: ${file} is not a file of the launch`);
  });
}

describe('acceptance-parts (card tooling-159)', () => {
  it('tooling-159: the time limit is twice the minutes and ten more, at least thirty', () => {
    deepStrictEqual([0, 9, 10, 14.2, 49.2].map(limitOf), [30, 30, 30, 39, 109]);
  });

  it('tooling-159: a launch over the target runs as its files in their order, cut at the target, an unmeasured file counted at its default; the entries are cut into parts in the table order, group by group, and genuine is left out', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: 9,
        long: {
          'l1.test.ts': 12,
          'l2.test.ts': 10,
          'l3.test.ts': 5,
          'l4.test.ts': 4,
        },
        boxes: 20,
        genuine: 3,
      },
    };
    deepStrictEqual(partsOfTable(LAUNCHES, table, suiteFiles), [
      {
        name: 'ssh 1/4',
        launches: 'local,second',
        minutes: limitOf(9 + UNMEASURED_LAUNCH_MINUTES),
      },
      {name: 'ssh 2/4', launches: 'long:l1.test.ts', minutes: limitOf(12)},
      {
        name: 'ssh 3/4',
        launches: 'long:l2.test.ts+l3.test.ts',
        minutes: limitOf(15),
      },
      {
        name: 'ssh 4/4',
        launches: 'long:l4.test.ts+new.test.ts',
        minutes: limitOf(4 + UNMEASURED_FILE_MINUTES),
      },
      {name: 'containers 1/1', launches: 'boxes', minutes: limitOf(20)},
    ]);
  });

  it('tooling-159: a launch measured by file whose files fit the target, or a runner launch measured by file, runs whole', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: {'one.test.ts': 2, 'two.test.ts': 3},
        long: {'l1.test.ts': 2},
        boxes: {'b1.test.ts': 1, 'b2.test.ts': 1},
      },
    };
    deepStrictEqual(partsOfTable(LAUNCHES, table, suiteFiles), [
      {
        name: 'ssh 1/2',
        launches: 'local,second',
        minutes: limitOf(5 + UNMEASURED_LAUNCH_MINUTES),
      },
      {
        name: 'ssh 2/2',
        launches: 'long',
        minutes: limitOf(2 + 4 * UNMEASURED_FILE_MINUTES),
      },
      {name: 'containers 1/1', launches: 'boxes', minutes: 30},
    ]);
  });

  it('tooling-159: launches the table keeps together share a part past the target, and the next one starts a part of its own', () => {
    const launches: Launch[] = [
      {label: 'pin-one', runner: 'runner', suite: 'suite-one'},
      {label: 'pin-two', runner: 'runner', suite: 'suite-two'},
      {label: 'loose', runner: 'runner', suite: 'suite-three'},
    ];
    deepStrictEqual(
      partsOfTable(
        launches,
        {
          targetMinutes: 15,
          together: [['pin-one', 'pin-two']],
          minutes: {'pin-one': 10, 'pin-two': 10, loose: 2},
        },
        suiteFiles,
      ),
      [
        {name: 'ssh 1/2', launches: 'pin-one,pin-two', minutes: limitOf(20)},
        {name: 'ssh 2/2', launches: 'loose', minutes: limitOf(2)},
      ],
    );
  });

  it('tooling-159, tooling-168, #2355, #3203: host cases pack by their minutes like any group, a primer stays with its case, a launch of the CLI-source editor packs like any other, and one with WSL distros is left out', () => {
    const launches: Launch[] = [
      {label: 'case-one', runner: 'runner-remote', suite: 'suite-ports'},
      {label: 'case-two-prime', runner: 'runner-remote', suite: 'suite-ports'},
      {label: 'case-two', runner: 'runner-remote', suite: 'suite-ports'},
      {label: 'cli-copy', kind: 'plain', suite: 'cli-copy', cliSource: true},
      {
        label: 'distros',
        runner: 'runner-remote',
        suite: 'suite-ports',
        wslDistros: true,
      },
    ];
    deepStrictEqual(
      partsOfTable(
        launches,
        {
          targetMinutes: 15,
          together: [['case-two-prime', 'case-two']],
          minutes: {
            'case-one': 14,
            'case-two-prime': 5,
            'case-two': 10,
            'cli-copy': 1,
            distros: 1,
          },
        },
        suiteFiles,
      ),
      [
        {name: 'hosts 1/2', launches: 'case-one', minutes: limitOf(14)},
        {
          name: 'hosts 2/2',
          launches: 'case-two-prime,case-two',
          minutes: limitOf(15),
        },
        {name: 'ssh 1/1', launches: 'cli-copy', minutes: limitOf(1)},
      ],
    );
  });

  it('tooling-159, tooling-168: a launch the table keeps together with another runs only with others, and a host case no longer does', () => {
    const held = heldTogether({
      targetMinutes: 15,
      together: [['local', 'second']],
      minutes: {},
    });
    deepStrictEqual(
      [
        held({label: 'local', runner: 'runner', suite: 'suite-local'}),
        held({
          label: 'case-one',
          runner: 'runner-remote',
          suite: 'suite-ports',
        }),
        held({label: 'long', kind: 'plain', suite: 'long'}),
      ],
      [true, false, false],
    );
  });

  it('tooling-159: a refresh reads file lines per launch, merged over the logs, and a launch without them from its stamps to the next launch or the end', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {kept: 4, long: {'old.test.ts': 1, 'l1.test.ts': 9}},
    };
    const first = [
      'job\tstep\t2026-11-05T01:00:00.000Z acceptance: launch local',
      'job\tstep\t2026-11-05T01:03:00.000Z acceptance: launch long',
      'job\tstep\t2026-11-05T01:20:00.000Z acceptance: file long/l1.test.ts 600.0',
      'job\tstep\t2026-11-05T01:20:00.100Z [ELIFECYCLE] Command failed with exit code 1.',
    ].join('\n');
    const second = [
      '2026-11-05T02:00:00.000Z acceptance: launch long',
      'a line with no stamp',
      '2026-11-05T02:10:00.000Z acceptance: file long/l2.test.ts 90.0',
      '2026-11-05T02:10:01.000Z acceptance: launch remote',
      '2026-11-05T02:11:31.000Z ##[group]Run pnpm acceptance:clean',
    ].join('\n');
    deepStrictEqual(refreshedTable(table, [first, second]), {
      targetMinutes: 15,
      minutes: {
        kept: 4,
        local: 3,
        long: {'old.test.ts': 1, 'l1.test.ts': 10, 'l2.test.ts': 1.5},
        remote: 1.5,
      },
    });
  });

  it('tooling-194: a table entry no run can match is named: a label no launch has, and a file its plain launch does not run', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: 9,
        gone: 4,
        long: {'l1.test.ts': 12, 'split.test.ts': 30},
        boxes: {'b1.test.ts': 2, 'b3.test.ts': 1},
      },
    };
    deepStrictEqual(staleEntriesOf(table, LAUNCHES, suiteFiles), [
      'gone: no launch has this label',
      'long: split.test.ts is not a file of the launch',
      'boxes: b3.test.ts is not a file of the launch',
    ]);
  });

  it("tooling-194: the repository's table names only labels its launches have and files they run", () => {
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    deepStrictEqual(
      staleEntriesOf(
        table,
        launchesOf(REPOSITORY_ROOT),
        suiteFilesIn(REPOSITORY_ROOT),
      ),
      [],
    );
  });

  it("#2643: the repository's table keeps remote with reconnect, whose suite reads the server remote kept, and its parts hold the two in one part", () => {
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const pair = ['remote', 'reconnect'];
    const holding = partsOfTable(
      launchesOf(REPOSITORY_ROOT),
      table,
      suiteFilesIn(REPOSITORY_ROOT),
    )
      .map(part =>
        part.launches.split(',').filter(label => pair.includes(label)),
      )
      .filter(labels => labels.length > 0);
    deepStrictEqual(
      [
        (table.together ?? []).some(labels =>
          pair.every(label => labels.includes(label)),
        ),
        holding,
      ],
      [true, [pair]],
    );
  });

  it("tooling-159, #2355, #3203: the repository's parts make every launch but the genuine ones, wsl, wsl-absent, wsl-nodistro, windows-host, ssh-win-bundled, mac-host, containers-wsl and containers-desktop, cli-path and cli-licence among them, each test file of a split launch exactly once, the same parts each time", () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const parts = partsOfTable(launches, table, suiteFilesIn(REPOSITORY_ROOT));
    const filesOf = suiteFilesIn(REPOSITORY_ROOT);
    /** Each launch a selection makes as its label, a plain one as each test file it runs. */
    function units(selected: string[]): string[] {
      const chosen = chosenLaunches(launches, selected);
      return typeof chosen === 'string'
        ? [chosen]
        : chosen.flatMap(launch =>
            launch.kind === 'plain'
              ? (launch.files ?? filesOf(launch.suite)).map(
                  file => `${launch.label}:${file}`,
                )
              : [launch.label],
          );
    }
    const made = parts.flatMap(part => units(part.launches.split(',')));
    const wanted = units([
      '@ssh',
      '@hosts',
      '@explorer',
      '@containers',
      'cli-path',
      'cli-licence',
      '!wsl',
      '!wsl-absent',
      '!wsl-nodistro',
      '!windows-host',
      '!ssh-win-bundled',
      '!mac-host',
      '!containers-wsl',
      '!containers-desktop',
    ]);
    deepStrictEqual(
      [
        [...made].sort(),
        made.length === new Set(made).size,
        partsOfTable(launches, table, suiteFilesIn(REPOSITORY_ROOT)),
      ],
      [[...wanted].sort(), true, parts],
    );
  });
});

/** The longest a platform group's text may be: a job is named by its group, and a long name stopped a run's matrix (#3552). */
const PLATFORM_GROUP_CHARACTERS = 64;

describe("acceptance-parts: the platform workflow's groups (#2763)", () => {
  it('#4465: a platform group whose launches, as a run selects them, hold a hostless launch beside another is a problem naming it, and a hostless launch in a group of its own is none, file entries and `!` included', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [
        hostlessGroupProblem('local,remote;wsl-absent; wsl-nodistro', launches),
        hostlessGroupProblem('local,wsl-absent;windows-host', launches),
        hostlessGroupProblem('wsl-absent,wsl-nodistro', launches),
        hostlessGroupProblem('wsl-absent:menus.test.ts,local', launches),
        hostlessGroupProblem(
          'wsl-absent:menus.test.ts+commands.test.ts',
          launches,
        ),
        hostlessGroupProblem('wsl-absent,local,!local', launches),
      ],
      [
        undefined,
        'a hostless launch needs a group of its own: local,wsl-absent',
        'a hostless launch needs a group of its own: wsl-absent,wsl-nodistro',
        'a hostless launch needs a group of its own: wsl-absent:menus.test.ts,local',
        undefined,
        undefined,
      ],
    );
  });

  it('#2763: a group that is one long launch measured by file is a job per run of its files at the platform target, an unmeasured file counted at its default; every other group is one job as written, blanks and empty groups dropped', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: 9,
        long: {
          'l1.test.ts': 30,
          'l2.test.ts': 15,
          'l3.test.ts': 20,
          'l4.test.ts': 4,
        },
        boxes: {'b1.test.ts': 5, 'b2.test.ts': 5},
      },
    };
    deepStrictEqual(
      [
        PLATFORM_TARGET_MINUTES,
        platformGroupsOf(
          ' local , second ;; long ; boxes;second;long:l2.test.ts;nothing; ',
          LAUNCHES,
          table,
          suiteFiles,
        ),
      ],
      [
        40,
        [
          {name: 'local,second', launches: 'local,second'},
          {name: 'long 1/3', launches: 'long:l1.test.ts'},
          {
            name: 'long 2/3',
            launches: 'long:l2.test.ts+l3.test.ts+l4.test.ts',
          },
          {name: 'long 3/3', launches: 'long:new.test.ts'},
          {name: 'boxes', launches: 'boxes'},
          {name: 'second', launches: 'second'},
          {name: 'long:l2.test.ts', launches: 'long:l2.test.ts'},
          {name: 'nothing', launches: 'nothing'},
        ],
      ],
    );
  });

  it('#2763: a run may ask for a finer target, and the same launch is then cut into more runs of its files, in their order', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        long: {
          'l1.test.ts': 30,
          'l2.test.ts': 15,
          'l3.test.ts': 20,
          'l4.test.ts': 4,
        },
      },
    };
    deepStrictEqual(platformGroupsOf('long', LAUNCHES, table, suiteFiles, 20), [
      {name: 'long 1/4', launches: 'long:l1.test.ts'},
      {name: 'long 2/4', launches: 'long:l2.test.ts'},
      {name: 'long 3/4', launches: 'long:l3.test.ts'},
      {name: 'long 4/4', launches: 'long:l4.test.ts+new.test.ts'},
    ]);
  });

  it('#2763: the platform target a run asks for is the default when empty, else a whole number of minutes from 10 to 120', () => {
    const accepted = ['', '10', '20', '120'].map(platformTargetOf);
    const refused = ['9', '121', '20.5', 'twenty', ' 20', '-20'].map(
      text => typeof platformTargetOf(text),
    );
    deepStrictEqual(
      [accepted, refused, platformTargetOf('121'), PLATFORM_TARGET_RANGE],
      [
        [PLATFORM_TARGET_MINUTES, 10, 20, 120],
        ['string', 'string', 'string', 'string', 'string', 'string'],
        "the platform target is a whole number of minutes from 10 to 120, not '121'",
        {least: 10, most: 120},
      ],
    );
  });

  it("#2763: the repository's split launches run each test file once, in order, each job at most the platform target unless one file is over it, at the default target and a finer one, and every group names launches a run makes", () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const filesOf = suiteFilesIn(REPOSITORY_ROOT);
    /** For each long launch, at `target`: how many jobs, each file run once in order, and each job within the target. */
    function splitAt(target: number): {
      groups: ReturnType<typeof platformGroupsOf>;
      split: Array<{
        label: string;
        jobs: number;
        once: boolean;
        within: boolean;
      }>;
    } {
      const groups = platformGroupsOf(
        'local,remote;containers-a;containers-b;containers-trust',
        launches,
        table,
        filesOf,
        target,
      );
      const split = ['containers-a', 'containers-b'].map(label => {
        const launch = launches.find(candidate => candidate.label === label);
        const measured = table.minutes[label];
        const files = groups
          .filter(group => group.launches.startsWith(`${label}:`))
          .map(group => group.launches.slice(label.length + 1).split('+'));
        return {
          label,
          jobs: files.length,
          once:
            launch?.kind === 'plain' &&
            files.flat().join() ===
              (launch.files ?? filesOf(launch.suite)).join(),
          within: files.every(
            stretch =>
              stretch.length === 1 ||
              stretch.reduce(
                (total, file) =>
                  total +
                  ((typeof measured === 'object'
                    ? measured[file]
                    : undefined) ?? UNMEASURED_FILE_MINUTES),
                0,
              ) <= target,
          ),
        };
      });
      return {groups, split};
    }
    const standard = splitAt(PLATFORM_TARGET_MINUTES);
    const finer = splitAt(20);
    deepStrictEqual(
      [
        standard.split.map(({once, within}) => ({once, within})),
        finer.split.map(({once, within}) => ({once, within})),
        standard.split.map(({jobs}) => jobs > 1),
        finer.split.map(
          ({label, jobs}) =>
            jobs >
            (standard.split.find(entry => entry.label === label)?.jobs ?? 0),
        ),
        [...standard.groups, ...finer.groups].filter(
          group =>
            typeof chosenLaunches(launches, group.launches.split(',')) ===
            'string',
        ),
      ],
      [
        [
          {once: true, within: true},
          {once: true, within: true},
        ],
        [
          {once: true, within: true},
          {once: true, within: true},
        ],
        [true, true],
        [true, true],
        [],
      ],
    );
  });

  it("#3557: the platform workflow's dispatch defaults are its schedule's, every launch they name is one the harness makes, and no group's text is over 64 characters", () => {
    const workflow = readFileSync(
      `${REPOSITORY_ROOT}/.github/workflows/platform.yml`,
      'utf8',
    );
    const labels = new Set(
      launchesOf(REPOSITORY_ROOT).map(launch => launch.label),
    );
    function textsOf(platform: string): string[] {
      return [
        new RegExp(
          `${platform}-launches:\\n(?:.*\\n)*?\\s+default: (\\S+)\\n`,
          'u',
        ).exec(workflow)?.[1] ?? '',
        new RegExp(`inputs\\.${platform}-launches \\|\\| '([^']+)'`, 'u').exec(
          workflow,
        )?.[1] ?? '',
      ];
    }
    function unknownIn(text: string): string[] {
      return text
        .split(/[;,]/u)
        .map(launch => launch.split(':')[0] ?? '')
        .filter(label => !labels.has(label));
    }
    function longGroupsIn(text: string): string[] {
      return text
        .split(';')
        .filter(group => group.length > PLATFORM_GROUP_CHARACTERS);
    }
    const [windowsDispatch = '', windowsSchedule = ''] = textsOf('windows');
    const [macosDispatch = '', macosSchedule = ''] = textsOf('macos');
    deepStrictEqual(
      [
        windowsDispatch === windowsSchedule && windowsDispatch !== '',
        macosDispatch === macosSchedule && macosDispatch !== '',
        unknownIn(windowsDispatch),
        unknownIn(macosDispatch),
        longGroupsIn(windowsDispatch),
        longGroupsIn(macosDispatch),
      ],
      [true, true, [], [], [], []],
    );
  });

  it("#4465: the platform workflow's Windows job counts as hostless exactly the launches the table makes hostless", () => {
    const workflow = readFileSync(
      `${REPOSITORY_ROOT}/.github/workflows/platform.yml`,
      'utf8',
    );
    const condition =
      /^\s+HOSTLESS: \$\{\{(.*)\}\}$/mu.exec(workflow)?.[1] ?? '';
    deepStrictEqual(
      [
        ...condition.matchAll(
          /contains\(matrix\.group\.launches, '([^']+)'\)/gu,
        ),
      ]
        .map(found => found[1])
        .sort(),
      launchesOf(REPOSITORY_ROOT)
        .filter(launch => hostlessRun([launch]))
        .map(launch => launch.label)
        .sort(),
    );
  });
});
