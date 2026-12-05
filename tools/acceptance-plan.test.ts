/**
 * @fileoverview acceptance-plan: the parts a dispatch's `parts` input asks for (#3879), and the summary of a run's parts.
 */

import {deepStrictEqual, strictEqual} from 'node:assert';
import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {launchesOf} from './acceptance-launches.ts';
import {
  PARTS_TABLE,
  type Part,
  partsOfTable,
  type PartsTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {
  dispatchParts,
  headSelection,
  namedParts,
  partsRequestOf,
  partsSummary,
} from './acceptance-plan.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A head's table of four parts in two groups. */
const TABLE: Part[] = [
  {name: 'ssh 1/2', launches: 'local,remote', minutes: 40},
  {name: 'ssh 2/2', launches: 'terminal,socket', minutes: 30},
  {name: 'containers 1/2', launches: 'containers-a:one.test.ts', minutes: 50},
  {name: 'containers 2/2', launches: 'containers-b', minutes: 30},
];

/** What acceptance-select plans for a head's change: one table part and the smoke part. */
const SELECTED: Part[] = [
  {name: 'ssh 2/2', launches: 'terminal,socket', minutes: 30},
  {
    name: 'smoke',
    launches: 'local,remote,containers-shutdown:reopen-locally-lines.test.ts',
    minutes: 60,
  },
];

/** The parts a dispatch runs for `parts` and `launches` over TABLE and SELECTED, and which of the two plans it read. */
async function dispatched(
  parts: string,
  launches: string,
): Promise<{
  result: Awaited<ReturnType<typeof dispatchParts>>;
  read: string[];
}> {
  const read: string[] = [];
  const result = await dispatchParts(
    parts,
    launches,
    () => {
      read.push('table');
      return TABLE;
    },
    () => {
      read.push('selected');
      return Promise.resolve(SELECTED);
    },
  );
  return {result, read};
}

/** The repository's own parts, as the head's table gives them. */
function repositoryParts(): Part[] {
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  return partsOfTable(
    launchesOf(REPOSITORY_ROOT),
    table,
    suiteFilesIn(REPOSITORY_ROOT),
  );
}

describe("acceptance-plan: a dispatch's parts input (#3879)", () => {
  it("a list of names runs those parts of the head's table in the table's order, each once, blanks and spaces around a name dropped", async () => {
    deepStrictEqual(
      await dispatched(' containers 2/2,ssh 1/2 ,, containers 2/2', 'all'),
      {result: [TABLE[0], TABLE[3]], read: ['table']},
    );
  });

  it("selected runs the parts acceptance-select plans for the head's change, and reads no table", async () => {
    deepStrictEqual(
      [await dispatched('selected', 'all'), await dispatched(' selected ', '')],
      [
        {result: SELECTED, read: ['selected']},
        {result: SELECTED, read: ['selected']},
      ],
    );
  });

  it("an unknown name is refused, naming every unknown name and listing the head's parts", async () => {
    deepStrictEqual(
      await dispatched('ssh 1/2, containers 8/31, smoke', 'all'),
      {
        result: {
          refusal:
            "parts: this head's plan has no part named 'containers 8/31', 'smoke'; its parts are 'ssh 1/2', 'ssh 2/2', 'containers 1/2', 'containers 2/2'",
        },
        read: ['table'],
      },
    );
  });

  it('a name differing in case or in its number is unknown', () => {
    deepStrictEqual(namedParts(['SSH 1/2', 'ssh 1/3'], TABLE), {
      refusal:
        "parts: this head's plan has no part named 'SSH 1/2', 'ssh 1/3'; its parts are 'ssh 1/2', 'ssh 2/2', 'containers 1/2', 'containers 2/2'",
    });
  });

  it('an empty or blank value asks for no parts, so the launches input decides, and reads neither plan', async () => {
    deepStrictEqual(
      [
        await dispatched('', 'local,remote'),
        await dispatched('   ', 'local,remote'),
      ],
      [
        {result: undefined, read: []},
        {result: undefined, read: []},
      ],
    );
  });

  it('commas alone name no part and are refused', async () => {
    deepStrictEqual(await dispatched(' , ,', 'all'), {
      result: {refusal: "parts ', ,' names no part"},
      read: [],
    });
  });

  it('both inputs at once are refused, for names and for selected; launches left at all or empty is not a second input', async () => {
    deepStrictEqual(
      [
        await dispatched('ssh 1/2', 'local,remote'),
        await dispatched('selected', 'none'),
        partsRequestOf('ssh 1/2', ' all '),
        partsRequestOf('selected', ''),
      ],
      [
        {
          result: {
            refusal:
              "parts and launches exclude each other: with parts 'ssh 1/2', leave launches at all, not 'local,remote'",
          },
          read: [],
        },
        {
          result: {
            refusal:
              "parts and launches exclude each other: with parts 'selected', leave launches at all, not 'none'",
          },
          read: [],
        },
        {kind: 'named', names: ['ssh 1/2']},
        {kind: 'selected'},
      ],
    );
  });

  it("every part of the repository's table has a name of its own, so a name picks one part", () => {
    const parts = repositoryParts();
    const names = parts.map(part => part.name);
    deepStrictEqual(
      {
        several: names.length > 1,
        distinct: new Set(names).size,
        picked: namedParts([names.at(-1) ?? '', names[0] ?? ''], parts),
      },
      {
        several: true,
        distinct: names.length,
        picked: [parts[0], parts.at(-1)],
      },
    );
  });
});

describe("acceptance-plan: the summary of a run's parts", () => {
  it('names each part with its launches, so a part of another run is found by its launches', () => {
    strictEqual(
      partsSummary(SELECTED),
      [
        '**VSCodium parts** (2), each with its launches:',
        '',
        '| part | launches |',
        '| --- | --- |',
        '| ssh 2/2 | `terminal,socket` |',
        '| smoke | `local,remote,containers-shutdown:reopen-locally-lines.test.ts` |',
        '',
      ].join('\n'),
    );
  });

  it('says none for a run of no part', () => {
    strictEqual(partsSummary([]), '**VSCodium parts:** none\n');
  });
});

/** A run of the command line with `parameters` and `input` on stdin: its status, stdout and stderr. */
function commandRun(
  parameters: readonly string[],
  input = '',
): {status: number | null; stdout: string; stderr: string} {
  const outcome = spawnSync(
    process.execPath,
    [path.join(REPOSITORY_ROOT, 'tools', 'acceptance-plan.ts'), ...parameters],
    {cwd: REPOSITORY_ROOT, encoding: 'utf8', input},
  );
  return {
    status: outcome.status,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
  };
}

describe("acceptance-plan: the head's selection and the command line", () => {
  it("the head's selection since its merge base with a branch names that base, and a head with no change has no part", async () => {
    const lines: string[] = [];
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    }).trim();
    deepStrictEqual(
      {
        parts: await headSelection('HEAD', line => {
          lines.push(line);
        }),
        lines,
      },
      {parts: [], lines: [`selected since ${head}, the merge base with HEAD`]},
    );
  });

  it("names print the head's parts as JSON, in the table's order", () => {
    const parts = repositoryParts();
    const named = [parts.at(-1)?.name, parts[0]?.name].join(',');
    deepStrictEqual(commandRun(['--parts', named, '--launches', 'all']), {
      status: 0,
      stdout: `${JSON.stringify([parts[0], parts.at(-1)])}\n`,
      stderr: '',
    });
  });

  it('a refusal and a blank parts exit 2 with their reason, and print no plan', () => {
    deepStrictEqual(
      [
        commandRun(['--parts', 'ssh 1/35', '--launches', 'local']),
        commandRun(['--parts', ' ', '--launches', 'all']),
      ],
      [
        {
          status: 2,
          stdout: '',
          stderr:
            "acceptance-plan: parts and launches exclude each other: with parts 'ssh 1/35', leave launches at all, not 'local'\n",
        },
        {
          status: 2,
          stdout: '',
          stderr:
            'acceptance-plan: parts is blank, so the launches input decides\n',
        },
      ],
    );
  });

  it('--summary prints the summary of the parts on stdin, and other arguments print the usage', () => {
    deepStrictEqual(
      [
        commandRun(['--summary'], JSON.stringify(SELECTED)),
        commandRun(['--parts', 'ssh 1/35']),
      ],
      [
        {status: 0, stdout: partsSummary(SELECTED), stderr: ''},
        {
          status: 2,
          stdout: '',
          stderr:
            'usage: node tools/acceptance-plan.ts --parts <selected | names> --launches <launches> | --summary < parts.json\n',
        },
      ],
    );
  });
});
