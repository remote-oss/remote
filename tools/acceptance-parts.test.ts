/**
 * @fileoverview acceptance-parts: the parts of a VSCodium run from the measured minutes.
 */

import {deepStrictEqual, throws} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {hostlessRun} from './acceptance-hostless.ts';
import {type Launch, launchesOf} from './acceptance-launches.ts';
import {
  driftOf,
  fileMinutesOf,
  heldTogether,
  hostlessGroupProblem,
  limitOf,
  PARTS_TABLE,
  type PartsTable,
  PLATFORM_GROUP_NAME_CHARACTERS,
  PLATFORM_TARGET_MINUTES,
  PLATFORM_TARGET_RANGE,
  partsOfTable,
  platformGroupNameOf,
  platformGroupsOf,
  platformTargetOf,
  refreshedTable,
  suiteFilesIn,
  tableProblemsOf,
  UNMEASURED_LAUNCH_MINUTES,
} from './acceptance-parts.ts';
import {chosenLaunches} from './acceptance.ts';
import {drifted} from './acceptance-weights.ts';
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
 * split or a rename leaves one behind, its minutes then count for nothing, and the new files have none (#4406). It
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

  it("#5903: a test file's minutes are the table's for a launch it measures by file, and none for a launch it measures whole or not at all", () => {
    const minutesOf = fileMinutesOf({
      targetMinutes: 15,
      minutes: {byFile: {'a.test.ts': 4}, whole: 9},
    });
    deepStrictEqual(
      [
        minutesOf('byFile', 'a.test.ts'),
        minutesOf('byFile', 'b.test.ts'),
        minutesOf('whole', 'a.test.ts'),
        minutesOf('absent', 'a.test.ts'),
      ],
      [4, undefined, undefined, undefined],
    );
  });

  it('tooling-159: a launch over the target runs as its files in their order, cut at the target; the entries are cut into parts in the table order, group by group, and genuine is left out', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: 9,
        long: {
          'l1.test.ts': 12,
          'l2.test.ts': 10,
          'l3.test.ts': 5,
          'l4.test.ts': 4,
          'new.test.ts': 3,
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
        minutes: limitOf(4 + 3),
      },
      {name: 'containers 1/1', launches: 'boxes', minutes: limitOf(20)},
    ]);
  });

  it('tooling-159: a launch measured by file whose files fit the target, or a runner launch measured by file, runs whole', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: {'one.test.ts': 2, 'two.test.ts': 3},
        long: {
          'l1.test.ts': 2,
          'l2.test.ts': 1,
          'l3.test.ts': 1,
          'l4.test.ts': 1,
          'new.test.ts': 1,
        },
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
        minutes: limitOf(6),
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

  it('#4406: the table lacks a test file of a launch measured by file with no minutes, a bound on a file with no minutes and a bound with no reason; a launch measured whole, a runner launch and a bounded file with minutes are whole', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: {'one.test.ts': 2},
        long: {'l1.test.ts': 12, 'l2.test.ts': 10, 'l4.test.ts': 4},
        boxes: 20,
      },
      bounds: {
        long: {'l1.test.ts': 'a new file: no run has measured it yet'},
        boxes: {'b1.test.ts': 'measured whole'},
        local: {'one.test.ts': ' '},
      },
    };
    deepStrictEqual(tableProblemsOf(LAUNCHES, table, suiteFiles), [
      'tests/acceptance/long/l3.test.ts has no minutes under minutes.long in tools/acceptance-parts.json: give it its measured minutes, or an upper bound with its reason under bounds.long',
      'tests/acceptance/long/new.test.ts has no minutes under minutes.long in tools/acceptance-parts.json: give it its measured minutes, or an upper bound with its reason under bounds.long',
      'bounds.boxes names b1.test.ts, which has no minutes to bound',
      'bounds.local gives one.test.ts no reason',
    ]);
  });

  it('#4406: the parts refuse a launch measured by file one of whose files has no minutes, and name it', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {long: {'l1.test.ts': 12}},
    };
    throws(() => partsOfTable(LAUNCHES, table, suiteFiles), {
      message:
        'tests/acceptance/long/l2.test.ts has no minutes under minutes.long in tools/acceptance-parts.json: give it its measured minutes, or an upper bound with its reason under bounds.long',
    });
  });

  it('#4406: a refresh drops the bound of a file a log measures, and a launch left with no bound, and keeps the other bounds', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        long: {'l1.test.ts': 20, 'l2.test.ts': 20},
        boxes: {'b1.test.ts': 9},
      },
      bounds: {
        long: {
          'l1.test.ts': 'not measured yet',
          'l2.test.ts': 'not measured yet',
        },
        boxes: {'b1.test.ts': 'not measured yet'},
      },
    };
    const runLog = [
      '2026-11-05T02:00:00.000Z acceptance: launch long',
      '2026-11-05T02:10:00.000Z acceptance: file long/l1.test.ts 90.0',
      '2026-11-05T02:10:01.000Z acceptance: launch boxes',
      '2026-11-05T02:10:30.000Z acceptance: file boxes/b1.test.ts 30.0',
    ].join('\n');
    deepStrictEqual(refreshedTable(table, [runLog]).bounds, {
      long: {'l2.test.ts': 'not measured yet'},
    });
  });

  it('#4406: drift is more than twice an entry and at least a minute more', () => {
    deepStrictEqual(
      [
        drifted(0.3, 4.3),
        drifted(2, 4),
        drifted(2, 4.1),
        drifted(0.1, 0.9),
        drifted(0, 1),
      ],
      [true, false, true, false, true],
    );
  });

  it('#4406: job logs name each file they measure as drift against its own minutes and each launch timed whole against its minutes in all; a file the table lacks, a label it lacks and a weight within its drift are not named', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        kept: 2,
        local: 3,
        long: {'l1.test.ts': 9, 'l2.test.ts': 0.3},
        boxes: 5,
      },
    };
    const runLog = [
      '2026-11-05T01:00:00.000Z acceptance: launch local',
      '2026-11-05T01:10:00.000Z acceptance: launch long',
      '2026-11-05T01:20:00.000Z acceptance: file long/l1.test.ts 600.0',
      '2026-11-05T01:20:00.000Z acceptance: file long/l2.test.ts 258.7',
      '2026-11-05T01:20:00.000Z acceptance: file long/l4.test.ts 600.0',
      '2026-11-05T01:21:00.000Z acceptance: launch boxes',
      '2026-11-05T01:44:00.000Z acceptance: file boxes/b1.test.ts 600.0',
      '2026-11-05T01:44:00.000Z acceptance: file boxes/b2.test.ts 780.0',
      '2026-11-05T01:44:00.000Z acceptance: launch unknown',
      '2026-11-05T01:54:00.000Z [ELIFECYCLE] Command failed with exit code 1.',
    ].join('\n');
    function line(where: string, stated: number, measured: number): string {
      return `${where} in tools/acceptance-parts.json is ${String(stated)} minutes, and the logs measure ${String(measured)}, more than twice its entry: refresh it from the same logs (--refresh)`;
    }
    deepStrictEqual(driftOf(table, [runLog]), [
      line('minutes.local', 3, 10),
      line('minutes.long["l2.test.ts"]', 0.3, 4.3),
      line('minutes.boxes', 5, 23),
    ]);
  });

  it('#4406: with no job logs, nothing is drift', () => {
    const table: PartsTable = {targetMinutes: 15, minutes: {local: 3}};
    deepStrictEqual(driftOf(table, []), []);
  });

  it("#4406: --check with a job log that measures one of the repository's file entries at drift fails and names it", () => {
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const [label, files] = Object.entries(table.minutes).find(
      (entry): entry is [string, Record<string, number>] =>
        typeof entry[1] === 'object',
    ) ?? ['', {}];
    const [file, minutes] = Object.entries(files)[0] ?? ['', 0];
    const folder = mkdtempSync(path.join(tmpdir(), 'parts-drift-'));
    try {
      const logFile = path.join(folder, 'job.log');
      writeFileSync(
        logFile,
        [
          `2026-11-05T01:00:00.000Z acceptance: launch ${label}`,
          `2026-11-05T01:30:00.000Z acceptance: file ${label}/${file} ${String((minutes * 2 + 2) * 60)}`,
          '2026-11-05T01:30:01.000Z [ELIFECYCLE] Command failed with exit code 1.',
        ].join('\n'),
      );
      const checkRun = spawnSync(
        process.execPath,
        [
          path.join(REPOSITORY_ROOT, 'tools', 'acceptance-parts.ts'),
          '--check',
          logFile,
        ],
        {encoding: 'utf8'},
      );
      deepStrictEqual(
        {
          status: checkRun.status,
          named: checkRun.stderr.includes(`minutes.${label}["${file}"]`),
        },
        {status: 1, named: true},
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it("#4406: the repository's table has minutes for every test file of each launch it measures by file, and each bound has minutes and a reason", () => {
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    deepStrictEqual(
      tableProblemsOf(
        launchesOf(REPOSITORY_ROOT),
        table,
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

  it("tooling-159, #2355, #3203: the repository's parts make every launch but the genuine ones, wsl, wsl-trust, wsl-absent, wsl-nodistro, windows-host, ssh-win-bundled, mac-host, containers-wsl, containers-distro-only, containers-desktop and containers-podman-machine, cli-path and cli-licence among them, each test file of a split launch exactly once, the same parts each time", () => {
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
      '!wsl-trust',
      '!wsl-absent',
      '!wsl-nodistro',
      '!windows-host',
      '!ssh-win-bundled',
      '!mac-host',
      '!containers-wsl',
      '!containers-distro-only',
      '!containers-wsl-window',
      '!containers-desktop',
      '!containers-desktop-tr',
      '!containers-dwsl',
      '!containers-podman-machine',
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

/** platform.yml's text. */
function platformWorkflow(): string {
  return readFileSync(
    `${REPOSITORY_ROOT}/.github/workflows/platform.yml`,
    'utf8',
  );
}

/** The dispatch default of a client's launches in `workflow`, the text after `default: ` up to the line's end. */
function dispatchDefaultOf(workflow: string, platform: string): string {
  return (
    new RegExp(
      `${platform}-launches:\\n(?:.*\\n)*?\\s+default: (.+)\\n`,
      'u',
    ).exec(workflow)?.[1] ?? ''
  );
}

/** The groups the Windows job of `workflow` takes when a run gives none: the schedule's. */
function windowsScheduleOf(workflow: string): string {
  return /inputs\.windows-launches \|\| '([^']+)'/u.exec(workflow)?.[1] ?? '';
}

/** macOS's three lists in `workflow`: the groups of every night, and the two halves of containers groups. */
function macosListsOf(workflow: string): string[] {
  return ['EVERY', 'EVEN', 'ODD'].map(
    name =>
      new RegExp(`MACOS_${name}: '([^']+)'`, 'u').exec(workflow)?.[1] ?? '',
  );
}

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

  it('#2763: a group that is one long launch measured by file is a job per run of its files at the platform target; every other group is one job as written, blanks and empty groups dropped', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        local: 9,
        long: {
          'l1.test.ts': 30,
          'l2.test.ts': 15,
          'l3.test.ts': 20,
          'l4.test.ts': 4,
          'new.test.ts': 3,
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
        20,
        [
          {name: 'local,second', launches: 'local,second'},
          {name: 'long 1/4', launches: 'long:l1.test.ts'},
          {name: 'long 2/4', launches: 'long:l2.test.ts'},
          {name: 'long 3/4', launches: 'long:l3.test.ts'},
          {name: 'long 4/4', launches: 'long:l4.test.ts+new.test.ts'},
          {name: 'boxes', launches: 'boxes'},
          {name: 'second', launches: 'second'},
          {name: 'long:l2.test.ts', launches: 'long:l2.test.ts'},
          {name: 'nothing', launches: 'nothing'},
        ],
      ],
    );
  });

  it('#3552: a group of more than 100 characters is named by its first 60, its count of launches and files, and a hash of its text, so two groups of one run never share a name; a shorter group keeps its text', () => {
    const files = [...Array.from({length: 30}).keys()].map(
      index => `f${String(index).padStart(2, '0')}.test.ts`,
    );
    const first = `long:${files.join('+')}`;
    const second = `long:${files.slice(0, 29).join('+')},local`;
    const groups = platformGroupsOf(
      `${first};${second};local`,
      LAUNCHES,
      {targetMinutes: 15, minutes: {}},
      suiteFiles,
    );
    const names = groups.map(group => group.name);
    deepStrictEqual(
      {
        names: names.map(name => name.replace(/, [0-9a-f]{8}\)$/u, ', hash)')),
        launches: groups.map(group => group.launches),
        distinct: new Set(names).size,
        short: names.every(
          name => name.length <= PLATFORM_GROUP_NAME_CHARACTERS,
        ),
        edge: [
          platformGroupNameOf('a'.repeat(100)),
          platformGroupNameOf('a'.repeat(101)).startsWith(`${'a'.repeat(60)}…`),
        ],
      },
      {
        names: [
          `${first.slice(0, 60)}… (30 entries, hash)`,
          `${second.slice(0, 60)}… (30 entries, hash)`,
          'local',
        ],
        launches: [first, second, 'local'],
        distinct: 3,
        short: true,
        edge: ['a'.repeat(100), true],
      },
    );
  });

  it('#2763: a run may ask for a coarser target, and the same launch is then cut into fewer runs of its files, in their order', () => {
    const table: PartsTable = {
      targetMinutes: 15,
      minutes: {
        long: {
          'l1.test.ts': 30,
          'l2.test.ts': 15,
          'l3.test.ts': 20,
          'l4.test.ts': 4,
          'new.test.ts': 3,
        },
      },
    };
    deepStrictEqual(platformGroupsOf('long', LAUNCHES, table, suiteFiles, 40), [
      {name: 'long 1/3', launches: 'long:l1.test.ts'},
      {
        name: 'long 2/3',
        launches: 'long:l2.test.ts+l3.test.ts+l4.test.ts',
      },
      {name: 'long 3/3', launches: 'long:new.test.ts'},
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
                    : undefined) ?? Number.NaN),
                0,
              ) <= target,
          ),
        };
      });
      return {groups, split};
    }
    const standard = splitAt(PLATFORM_TARGET_MINUTES);
    const finer = splitAt(10);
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

  it("#3557, #4706: the Windows dispatch default is its schedule's; macOS's groups are those of every night and two halves of containers groups, each group in one list, which an empty dispatch default takes; every launch they name is one the harness makes, and no group's text is over 64 characters", () => {
    const workflow = platformWorkflow();
    const labels = new Set(
      launchesOf(REPOSITORY_ROOT).map(launch => launch.label),
    );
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
    const windowsDispatch = dispatchDefaultOf(workflow, 'windows');
    const windowsSchedule = windowsScheduleOf(workflow);
    const macosLists = macosListsOf(workflow);
    const macosGroups = macosLists.join(';').split(';');
    deepStrictEqual(
      [
        windowsDispatch === windowsSchedule && windowsDispatch !== '',
        dispatchDefaultOf(workflow, 'macos'),
        macosLists.every(text => text !== ''),
        macosGroups.filter(
          (group, index) => macosGroups.indexOf(group) !== index,
        ),
        unknownIn(windowsDispatch),
        unknownIn(macosLists.join(';')),
        longGroupsIn(windowsDispatch),
        longGroupsIn(macosLists.join(';')),
      ],
      [true, "''", true, [], [], [], [], []],
    );
  });

  it("#5596: containers-context is a group of its own in the Windows lists and in macOS's, which it ran past 120 minutes in a group of several on both clients, so the plan splits it by file into jobs each within the target or of one file", () => {
    const workflow = platformWorkflow();
    const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
    const label = 'containers-context';
    const minutes = table.minutes[label];
    function groupsNaming(text: string): string[] {
      return text
        .split(';')
        .filter(group =>
          group.split(',').some(entry => entry.split(':')[0] === label),
        );
    }
    function minutesOf(file: string): number {
      return typeof minutes === 'object' ? (minutes[file] ?? 0) : 0;
    }
    const jobs = platformGroupsOf(
      label,
      launchesOf(REPOSITORY_ROOT),
      table,
      suiteFilesIn(REPOSITORY_ROOT),
    );
    deepStrictEqual(
      [
        [
          dispatchDefaultOf(workflow, 'windows'),
          windowsScheduleOf(workflow),
          macosListsOf(workflow).join(';'),
        ].map(groupsNaming),
        jobs.length > 1,
        jobs
          .filter(eachJob => {
            const files = (eachJob.launches.split(':')[1] ?? '').split('+');
            return (
              files.length > 1 &&
              files.reduce((total, file) => total + minutesOf(file), 0) >
                PLATFORM_TARGET_MINUTES
            );
          })
          .map(eachJob => eachJob.name),
      ],
      [[[label], [label], [label]], true, []],
    );
  });

  it("#4465: the platform workflow's Windows job counts as hostless exactly the launches the table makes hostless", () => {
    const workflow = platformWorkflow();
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
