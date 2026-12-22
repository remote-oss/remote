/**
 * @fileoverview nightly-judge: the issues of the nightly run's reds (#4706).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {Launch} from './acceptance-launches.ts';
import type {SourceGraph} from './acceptance-reach.ts';
import type {KnownRed, LaunchOutcome} from './known-reds.ts';
import {
  type Action,
  type Command,
  ENVIRONMENT_OWNER,
  issueTitleOf,
  caseOf,
  judgeNight,
  judgeRequestOf,
  JUDGE_USAGE,
  LOOKBACK_RUNS,
  MESSAGE_LIMIT,
  NEW_ISSUES_CAP,
  NightReadError,
  NightSources,
  ownerFinder,
  isProductFile,
  ownerOf,
  passedRows,
  type RedRange,
  planOf,
  productFolders,
  quoted,
  rowSources,
  SEARCH_LIMIT,
} from './nightly-judge.ts';
import {describePosixClientPaths} from './platform-scope.ts';
import {ended, failedRow, freshFolder} from './night-fixtures.ts';
import type {Red} from './night-outcomes.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** The time a row that starts the program in a Node.js of its own may take. */
const SPAWN_TIMEOUT = 60_000;

/** A command that fails as gh does, with `stderr` in its error. */
function failing(stderr: string): () => string {
  return () => {
    throw Object.assign(new Error('Command failed: gh run download'), {
      stderr,
    });
  };
}

/** What `run` throws, or undefined when it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Writes into `folder` the record of a launch `ssh` whose row c9-row is red. */
function writeRedRow(folder: string): void {
  writeFileSync(
    path.join(folder, 'ssh.json'),
    JSON.stringify({
      label: 'ssh',
      exitCode: 1,
      outcome: ended([failedRow('c9-row', 'ssh-core/zz.test.ts')]),
    }),
  );
}

/** A command that answers by the first argument list `answers` matches, and records every call. */
function fakeCommand(
  answers: ReadonlyArray<
    [RegExp, string | ((commandArguments: readonly string[]) => string)]
  >,
): {command: Command; calls: Array<{line: string; input?: string}>} {
  const calls: Array<{line: string; input?: string}> = [];
  function command(
    program: string,
    commandArguments: readonly string[],
    input?: string,
  ): string {
    const line = [program, ...commandArguments].join(' ');
    calls.push(input === undefined ? {line} : {line, input});
    const answer = answers.find(([pattern]) => pattern.test(line))?.[1];
    if (answer === undefined) {
      throw new Error(`no answer for ${line}`);
    }
    return typeof answer === 'string' ? answer : answer(commandArguments);
  }
  return {command, calls};
}

describe('nightly-judge: the reds of a night (#4706)', () => {
  it('#4706: the passed rows are keyed by launch, file and title', () => {
    deepStrictEqual(
      [
        ...passedRows([
          {
            label: 'one',
            exitCode: 0,
            outcome: ended([], [{file: 'suite/a.test.ts', title: 'ok'}]),
          },
          {label: 'two', exitCode: 1},
        ]),
      ],
      ['one\tsuite/a.test.ts\tok'],
    );
  });

  it('#4706: a quoted message has its credentials redacted, keeps a hex digest, and is cut at the limit', () => {
    const token = `ghp_${'A1b2'.repeat(9)}`;
    const shaped = `Ab1${'xY9'.repeat(14)}`;
    const digest = 'a'.repeat(64);
    deepStrictEqual(
      [
        quoted(`with ${token} inside`),
        quoted(
          `github_pat_${'Q'.repeat(30)} and password=hunter2 and Bearer ${'z'.repeat(20)}`,
        ),
        quoted(
          '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY----- after',
        ),
        quoted(`shaped ${shaped} and digest ${digest}`),
        quoted('word '.repeat(MESSAGE_LIMIT)),
      ],
      [
        'with [redacted] inside',
        '[redacted] and [redacted] and [redacted]',
        '[redacted] after',
        `shaped [redacted] and digest ${digest}`,
        `${'word '.repeat(MESSAGE_LIMIT).slice(0, MESSAGE_LIMIT)}\n… (cut at ${String(MESSAGE_LIMIT)} characters)`,
      ],
    );
  });

  it("#4706: an issue's title names the launch, the row's file and title, or the launch alone, cut at 250 characters; a case is a title's leading id", () => {
    const rowRed: Red = {
      launch: 'ssh',
      file: 'ssh-core/a.test.ts',
      title: 'c120-dash-host: two pages',
      message: '',
    };
    const launch: Red = {launch: 'ssh', message: ''};
    const long: Red = {
      launch: 'ssh',
      file: 'f.test.ts',
      title: 'x'.repeat(300),
      message: '',
    };
    deepStrictEqual(
      [
        issueTitleOf(rowRed),
        issueTitleOf(launch),
        issueTitleOf(long).length,
        caseOf(rowRed),
        caseOf(launch),
        caseOf({...rowRed, title: 'plain words'}),
      ],
      [
        'nightly red: ssh: ssh-core/a.test.ts: c120-dash-host: two pages',
        'nightly red: ssh: the launch',
        250,
        'c120-dash-host',
        undefined,
        'plain words',
      ],
    );
  });
});

describe('nightly-judge: the owner of a new issue (#4706)', () => {
  /** A graph where a.test.ts imports helper.ts, which imports deep.ts and a package's source. */
  const graph: SourceGraph = {
    dependents: new Map(),
    users: new Map(),
    importers: new Map([
      [
        'tests/acceptance/suite/helper',
        new Set(['tests/acceptance/suite/a.test.ts']),
      ],
      [
        'tests/acceptance/suite/deep',
        new Set(['tests/acceptance/suite/helper.ts']),
      ],
      [
        'packages/lib-x/src/index',
        new Set(['tests/acceptance/suite/helper.ts']),
      ],
      [
        'tests/acceptance/suite/other',
        new Set(['tests/acceptance/suite/b.test.ts']),
      ],
    ]),
    acceptanceByName: false,
  };

  it("#4706: a row's sources are its file and what it imports in tests/acceptance, at any depth; with no graph, its file", () => {
    deepStrictEqual(
      [
        [...rowSources('suite/a.test.ts', graph)].sort(),
        [...rowSources('suite/a.test.ts', undefined)],
      ],
      [
        [
          'tests/acceptance/suite/a.test',
          'tests/acceptance/suite/deep',
          'tests/acceptance/suite/helper',
        ],
        ['tests/acceptance/suite/a.test'],
      ],
    );
  });

  it("#4706: a launch's product packages are remote-ssh and the extensions it installs", () => {
    const plain: Launch = {
      label: 'c',
      kind: 'plain',
      suite: 'c',
      withExtensions: ['remote-oss.remote-containers'],
    };
    const bare: Launch = {label: 'b', kind: 'plain', suite: 'b'};
    const runner: Launch = {
      label: 'local',
      runner: 'runner',
      suite: 'suite-local',
    };
    deepStrictEqual(
      [
        productFolders(plain),
        productFolders(runner),
        productFolders(undefined),
        productFolders(bare),
      ],
      [
        ['packages/remote-ssh', 'packages/remote-containers'],
        ['packages/remote-ssh'],
        ['packages/remote-ssh'],
        ['packages/remote-ssh'],
      ],
    );
  });

  it('#4706: the owner is the newest merged pull request touching the sources or a product package, otherwise the environment', () => {
    const sources = new Set(['tests/acceptance/suite/helper']);
    const folders = ['packages/remote-ssh'];
    const pulls = [
      {number: 9, author: 'bot-nine', files: ['docs/a.md']},
      {
        number: 8,
        author: 'bot-eight',
        files: ['tests/acceptance/suite/helper.ts'],
      },
      {number: 7, author: 'bot-seven', files: ['packages/remote-ssh/src/a.ts']},
    ];
    /** The pull requests `merged` between runs 98, green, and 99, the first red. */
    function between(merged: RedRange['pulls']): RedRange {
      return {green: '98', firstRed: '99', pulls: merged};
    }
    const owners = [
      ownerOf(between(pulls), sources, folders),
      ownerOf(between(pulls.slice(2)), sources, folders),
      ownerOf(between(pulls.slice(0, 1)), sources, folders),
      ownerOf(undefined, sources, folders),
    ];
    deepStrictEqual(
      [
        owners.map(owner => [owner.login, owner.pull]),
        owners[3]?.reason.includes(`last ${String(LOOKBACK_RUNS)}`),
      ],
      [
        [
          ['bot-eight', 8],
          ['bot-seven', 7],
          [ENVIRONMENT_OWNER, undefined],
          [ENVIRONMENT_OWNER, undefined],
        ],
        true,
      ],
    );
  });

  it('#5453: a product package counts only its own files: an earlier change to its source beats newer ones to its unit tests and its notes', () => {
    const folder = 'packages/remote-ssh';
    const owner = ownerOf(
      {
        green: '98',
        firstRed: '99',
        pulls: [
          {
            number: 12,
            author: 'bot-twelve',
            files: [`${folder}/test/unit/a.test.ts`],
          },
          {number: 11, author: 'bot-eleven', files: [`${folder}/CHANGELOG.md`]},
          {number: 10, author: 'bot-ten', files: [`${folder}/src/a.ts`]},
        ],
      },
      new Set(),
      [folder],
    );
    deepStrictEqual(
      [
        [owner.login, owner.pull],
        [
          `${folder}/src/a.ts`,
          `${folder}/package.json`,
          `${folder}/test/unit/a.test.ts`,
          `${folder}/README.md`,
          'packages/remote-ssh-extra/src/a.ts',
        ].map(file => isProductFile(file, folder)),
      ],
      [
        ['bot-ten', 10],
        [true, true, false, false, false],
      ],
    );
  });

  it('#5453: a pull request whose author is not a bot- account gives the environment, and the reason names it, its author and both nightlies', () => {
    const owner = ownerOf(
      {
        green: '98',
        firstRed: '99',
        pulls: [
          {
            number: 7,
            author: 'usr-maintainer',
            files: ['packages/remote-ssh/src/a.ts'],
          },
        ],
      },
      new Set(),
      ['packages/remote-ssh'],
    );
    deepStrictEqual(
      [
        owner.login,
        owner.pull,
        ['#7', 'usr-maintainer', 'run 98', 'run 99'].filter(
          part => !owner.reason.includes(part),
        ),
      ],
      [ENVIRONMENT_OWNER, 7, []],
    );
  });
});

describe('nightly-judge: the plan of a night (#4706)', () => {
  const known: KnownRed = {
    launch: 'ssh',
    file: 'ssh-core/k.test.ts',
    platform: 'linux',
    title: 'known',
    card: 11,
    owner: 'bot-a',
    evidence: 1,
    added: '2026-12-01',
  };
  /** A red row of `title` in launch ssh. */
  function redRow(title: string, file = 'ssh-core/a.test.ts'): Red {
    return {launch: 'ssh', file, title, message: `${title} message`};
  }
  /** The plan of `reds` with the given open issues and cases. */
  function plan(
    reds: readonly Red[],
    passed: readonly string[] = [],
    knownReds: readonly KnownRed[] = [known],
  ): Action[] {
    return planOf({
      runId: '100',
      commit: 'abcdef0123456789',
      reds,
      passed: new Set(passed),
      knownReds,
      openIssues: new Map([
        ['nightly red: ssh: ssh-core/a.test.ts: filed', 12],
      ]),
      issueOfCase: name => (name === 'c7-case' ? 13 : undefined),
      ownerFor: () => ({login: 'bot-b', pull: 5, reason: '#5 touched it'}),
    });
  }

  it('#4706: a known red, a red with an open issue and a red whose case has an issue each get a sighting; another red gets a new issue; a red seen twice counts once', () => {
    const actions = plan([
      redRow('known', 'ssh-core/k.test.ts'),
      redRow('filed'),
      redRow('c7-case: it'),
      redRow('new one'),
      redRow('new one'),
    ]);
    deepStrictEqual(
      [
        actions.map(action =>
          action.kind === 'create'
            ? [action.kind, action.title, action.assignee]
            : [action.kind, action.issue],
        ),
        actions[0]?.body.startsWith(
          '(nightly-judge) Red again in the nightly run 100 at `abcdef012`: ssh: ssh-core/k.test.ts: known',
        ),
        actions[3]?.body.includes('**Owner:** `bot-b`: #5 touched it.'),
      ],
      [
        [
          ['sighting', 11],
          ['sighting', 12],
          ['sighting', 13],
          ['create', 'nightly red: ssh: ssh-core/a.test.ts: new one', 'bot-b'],
        ],
        true,
        true,
      ],
    );
  });

  it("#4706: an entry of another platform names no row of the night: its row's red gets an issue of its own, and its row green tonight gets no now-green comment", () => {
    const windows: KnownRed = {...known, platform: 'windows'};
    const passedWindows: KnownRed = {
      ...known,
      platform: 'macos',
      title: 'green',
      card: 14,
    };
    deepStrictEqual(
      plan(
        [redRow('known', 'ssh-core/k.test.ts')],
        ['ssh\tssh-core/k.test.ts\tgreen'],
        [windows, passedWindows],
      ).map(action =>
        action.kind === 'create'
          ? [action.kind, action.title]
          : [action.kind, action.issue],
      ),
      [['create', 'nightly red: ssh: ssh-core/k.test.ts: known']],
    );
  });

  it('#4706: past the cap the reds go on one summary issue for the environment; a known red green tonight gets a now-green comment; a message cannot close its fence', () => {
    const many = [...Array(NEW_ISSUES_CAP + 2).keys()].map(index =>
      redRow(`row ${String(index)}`),
    );
    const actions = plan(many, ['ssh\tssh-core/k.test.ts\tknown']);
    const creates = actions.filter(
      (action): action is Extract<Action, {kind: 'create'}> =>
        action.kind === 'create',
    );
    const summary = creates.at(-1);
    const fence = plan([{...redRow('fence'), message: 'a ````` b'}])[0];
    deepStrictEqual(
      [
        creates.length,
        summary?.assignee,
        summary?.title,
        actions.at(-1)?.kind,
        fence?.body.includes('a ``` b'),
      ],
      [
        NEW_ISSUES_CAP + 1,
        ENVIRONMENT_OWNER,
        'nightly red: 2 more reds of the nightly run 100',
        'now-green',
        true,
      ],
    );
  });
});

describe('nightly-judge: the reads and writes on GitHub (#4706)', () => {
  it("#4706: a run's commit, the earlier scheduled runs before it, the open issues and an issue of a case come from the API", () => {
    const {command} = fakeCommand([
      [/actions\/runs\/100 --jq \.head_sha/, 'c0ffee\n'],
      [
        /workflows\/ci\.yml\/runs/,
        '101\tnewer\n100\tsame\n99\tprevious\n98\tolder\n',
      ],
      [
        /issues\?labels=nightly-red/,
        '12\tnightly red: a: b: c\n14\twith\ttab\n',
      ],
      [/search\/issues .*"c7"/, '13\tnightly red: a: b: c7\n'],
      [/search\/issues/, '\n'],
    ]);
    const sources = new NightSources(command, 'owner/repo');
    deepStrictEqual(
      [
        sources.commitOf('100'),
        sources.earlierRuns('100'),
        [...sources.openIssues()],
        sources.issueOfCase('c7', ''),
        sources.issueOfCase('c"8', ''),
      ],
      [
        'c0ffee',
        [
          {runId: '99', commit: 'previous'},
          {runId: '98', commit: 'older'},
        ],
        [
          ['nightly red: a: b: c', 12],
          ['with\ttab', 14],
        ],
        13,
        undefined,
      ],
    );
  });

  /** The `q` of each search the calls made, in order. */
  function searchesOf(calls: ReadonlyArray<{line: string}>): string[] {
    return calls
      .map(call => /-f (q=.*?) -f sort=/.exec(call.line)?.[1])
      .filter(search => search !== undefined);
  }

  it('#5377: a case named with a label is searched by its label, within the limit, and the hit whose title holds the whole name is taken', () => {
    const name = `F-0101 AC-20 (ruling-1808-wait-part): ${'a Docker CLI that answers late '.repeat(8).trim()}`;
    const {command, calls} = fakeCommand([
      [
        /search\/issues/,
        `21\tnightly red: x: y: other (ruling-1808-wait-part) case\n20\tnightly red: x: y: ${name}\n`,
      ],
    ]);
    const found = new NightSources(command, 'owner/repo').issueOfCase(name, '');
    const [search = ''] = searchesOf(calls);
    deepStrictEqual(
      [
        found,
        search.includes('"ruling-1808-wait-part"'),
        search.length - 'q='.length <= SEARCH_LIMIT,
      ],
      [20, true, true],
    );
  });

  it('#5377: a case of 300 characters with no label is searched by a prefix cut at a space, within the limit', () => {
    const name = 'word '.repeat(60).trim();
    const {command, calls} = fakeCommand([[/search\/issues/, '\n']]);
    new NightSources(command, 'owner/repo').issueOfCase(name, '');
    const [search = ''] = searchesOf(calls);
    const term = /"(.*)"$/.exec(search)?.[1] ?? '';
    deepStrictEqual(
      [
        name.length,
        search.length - 'q='.length <= SEARCH_LIMIT,
        name.startsWith(term) && name[term.length] === ' ',
      ],
      [299, true, true],
    );
  });

  it('#5377: a case of 300 characters with no label takes the issue whose title is the one filed for its red, cut short', () => {
    const redRow: Red = {
      launch: 'x',
      file: 'y.test.ts',
      title: 'word '.repeat(60).trim(),
      message: 'failed',
    };
    const filed = issueTitleOf(redRow);
    const {command} = fakeCommand([
      [
        /search\/issues/,
        `21\tnightly red: x: y.test.ts: word word\n20\t${filed}\n`,
      ],
    ]);
    deepStrictEqual(
      [
        filed.endsWith('…'),
        new NightSources(command, 'owner/repo').issueOfCase(
          String(redRow.title),
          filed,
        ),
      ],
      [true, 20],
    );
  });

  it('#5377: a search whose hits name the case only in part gives no issue, so a new one is filed', () => {
    const name = 'F-0101 AC-20 (ruling-1808-wait-part): the whole name';
    const {command} = fakeCommand([
      [
        /search\/issues/,
        '21\tnightly red: x: y: (ruling-1808-wait-part) another case\n',
      ],
    ]);
    deepStrictEqual(
      new NightSources(command, 'owner/repo').issueOfCase(name, ''),
      undefined,
    );
  });

  it("#4706: a run's records are downloaded once, and a run without outcomes has none", () => {
    const {command, calls} = fakeCommand([
      [
        /run download 99 /,
        commandArguments => {
          const folder = String(
            commandArguments[commandArguments.indexOf('--dir') + 1],
          );
          mkdirSync(path.join(folder, 'outcomes-x-0'));
          writeFileSync(
            path.join(folder, 'outcomes-x-0', 'one.json'),
            JSON.stringify({label: 'one', exitCode: 0}),
          );
          return '';
        },
      ],
      [/run download 98 /, failing('no valid artifacts found to download\n')],
    ]);
    const sources = new NightSources(command, 'owner/repo');
    deepStrictEqual(
      [
        sources.recordsOf('99'),
        sources.recordsOf('99'),
        sources.recordsOf('98'),
        calls.filter(call => call.line.includes('run download 99')).length,
      ],
      [[{label: 'one', exitCode: 0}], [{label: 'one', exitCode: 0}], [], 1],
    );
  });

  it('#4706: the merged pull requests of a range are the first-parent commits that name one, with their files and authors, each author read once', () => {
    const {command, calls} = fakeCommand([
      [/^git log/, 'aaa\tone (#7)\nbbb\tno number\nccc\tagain (#7)\n'],
      [/diff-tree .* aaa/, 'x.ts\n'],
      [/diff-tree .* ccc/, 'y.ts\nz.ts\n'],
      [/pulls\/7/, 'bot-seven\n'],
    ]);
    const sources = new NightSources(command, 'owner/repo');
    deepStrictEqual(
      [
        sources.pullsBetween('base', 'head'),
        calls.filter(call => call.line.includes('pulls/7')).length,
      ],
      [
        [
          {number: 7, author: 'bot-seven', files: ['x.ts']},
          {number: 7, author: 'bot-seven', files: ['y.ts', 'z.ts']},
        ],
        1,
      ],
    );
  });

  it('#4706: an action creates an issue with the label and assignee, or comments, each body on standard input; the label is made', () => {
    const {command, calls} = fakeCommand([[/./, '']]);
    const sources = new NightSources(command, 'owner/repo');
    sources.take({kind: 'create', title: 'T', body: 'B', assignee: 'bot-x'});
    sources.take({kind: 'sighting', issue: 12, body: 'S'});
    sources.ensureLabel();
    deepStrictEqual(
      [
        calls.map(call => [
          call.line.split(' ').slice(0, 3).join(' '),
          call.input,
        ]),
        calls[0]?.line.includes('--label nightly-red --assignee bot-x'),
      ],
      [
        [
          ['gh issue create', 'B'],
          ['gh issue comment', 'S'],
          ['gh label create', undefined],
        ],
        true,
      ],
    );
  });

  it('#4706: the owner of a row comes from the pull requests since its last green nightly, of a launch from its last green launch; with neither, the environment', () => {
    /** The record of a green launch `label` with the passed rows `passes`. */
    function green(label: string, passes: LaunchOutcome['passes']): string {
      return JSON.stringify({label, exitCode: 0, outcome: ended([], passes)});
    }
    const {command} = fakeCommand([
      [/workflows\/ci\.yml\/runs/, '99\tgreenrow\n98\tgreenlaunch\n'],
      [
        /run download (99|98) /,
        commandArguments => {
          const folder = String(
            commandArguments[commandArguments.indexOf('--dir') + 1],
          );
          const runId = String(commandArguments[2]);
          writeFileSync(
            path.join(folder, 'a.json'),
            runId === '99'
              ? green('ssh', [{file: 'suite/a.test.ts', title: 'row'}])
              : green('lone', []),
          );
          return '';
        },
      ],
      [/^git log .* greenrow\.\.tonight/, 'aaa\trow fix (#8)\n'],
      [/^git log .* greenlaunch\.\.tonight/, 'bbb\tlaunch fix (#9)\n'],
      [/diff-tree .* aaa/, 'tests/acceptance/suite/a.test.ts\n'],
      [/diff-tree .* bbb/, 'packages/remote-ssh/src/x.ts\n'],
      [/pulls\/8/, 'bot-eight\n'],
      [/pulls\/9/, 'bot-nine\n'],
    ]);
    const finder = ownerFinder(
      new NightSources(command, 'owner/repo'),
      '100',
      'tonight',
      [],
      undefined,
    );
    deepStrictEqual(
      [
        finder({
          launch: 'ssh',
          file: 'suite/a.test.ts',
          title: 'row',
          message: '',
        }).login,
        finder({launch: 'lone', message: ''}).login,
        finder({
          launch: 'ssh',
          file: 'suite/never.test.ts',
          title: 'never',
          message: '',
        }).login,
      ],
      ['bot-eight', 'bot-nine', ENVIRONMENT_OWNER],
    );
  });

  it('#5453: a red is blamed on the pull requests merged between its last green nightly and its first red one, not on those merged while it stays red', () => {
    const rows = [
      {file: 'suite/a.test.ts', title: 'broke'},
      {file: 'suite/b.test.ts', title: 'flaked'},
    ];
    const {command} = fakeCommand([
      [/workflows\/ci\.yml\/runs/, '99\tfirstred\n98\tgreen\n'],
      [
        /run download (99|98) /,
        commandArguments => {
          const folder = String(
            commandArguments[commandArguments.indexOf('--dir') + 1],
          );
          writeFileSync(
            path.join(folder, 'a.json'),
            JSON.stringify(
              commandArguments[2] === '98'
                ? {label: 'ssh', exitCode: 0, outcome: ended([], rows)}
                : {
                    label: 'ssh',
                    exitCode: 1,
                    outcome: ended(
                      rows.map(entry => failedRow(entry.title, entry.file)),
                    ),
                  },
            ),
          );
          return '';
        },
      ],
      [/^git log .* green\.\.firstred/, 'aaa\tbreaks a (#8)\n'],
      [
        /^git log .* green\.\.tonight/,
        'ccc\ttouches both (#10)\naaa\tbreaks a (#8)\n',
      ],
      [/diff-tree .* aaa/, 'tests/acceptance/suite/a.test.ts\n'],
      [
        /diff-tree .* ccc/,
        'tests/acceptance/suite/a.test.ts\ntests/acceptance/suite/b.test.ts\n',
      ],
      [/pulls\/8/, 'bot-eight\n'],
      [/pulls\/10/, 'bot-ten\n'],
    ]);
    const finder = ownerFinder(
      new NightSources(command, 'owner/repo'),
      '100',
      'tonight',
      [],
      undefined,
    );
    const owners = rows.map(entry =>
      finder({launch: 'ssh', ...entry, message: ''}),
    );
    deepStrictEqual(
      [
        owners.map(owner => [owner.login, owner.pull]),
        owners.map(
          owner =>
            owner.reason.includes('(run 98)') &&
            owner.reason.includes('(run 99)'),
        ),
      ],
      [
        [
          ['bot-eight', 8],
          [ENVIRONMENT_OWNER, undefined],
        ],
        [true, true],
      ],
    );
  });

  it("#5453: a run without outcomes says so in its own line, in place of gh's, and gives no records; any other failure of the download throws, naming the run and gh's first line", () => {
    const lines: string[] = [];
    const {command} = fakeCommand([
      [/run download 97 /, failing('no valid artifacts found to download\n')],
      [/run download 96 /, failing('HTTP 502: Bad Gateway\n')],
    ]);
    const sources = new NightSources(command, 'owner/repo', line => {
      lines.push(line);
    });
    const thrown = thrownBy(() => sources.recordsOf('96'));
    deepStrictEqual(
      [
        sources.recordsOf('97'),
        lines,
        thrown instanceof NightReadError,
        String((thrown as Error | undefined)?.message),
      ],
      [
        [],
        ['nightly-judge: run 97 left no outcomes'],
        true,
        'nightly-judge: the outcomes of run 96 could not be read: HTTP 502: Bad Gateway',
      ],
    );
  });
});

describe('nightly-judge: the program (#4706)', () => {
  it('#4706: the arguments are the run and the outcomes folder, with --apply or without', () => {
    deepStrictEqual(
      [
        ['--run', '12', '--outcomes', 'dir'],
        ['--outcomes', 'dir', '--run', '12', '--apply'],
        ['--run', 'x', '--outcomes', 'dir'],
        ['--run', '12', '--outcomes'],
        ['--run', '12', '--folder', 'dir'],
        [],
      ].map(judgeRequestOf),
      [
        {runId: '12', outcomes: 'dir', apply: false},
        {runId: '12', outcomes: 'dir', apply: true},
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('#4706: a dry run prints the actions and takes none; --apply makes the label and takes each', () => {
    const folder = freshFolder('nightly-judge-test-');
    try {
      writeRedRow(folder);
      writeFileSync(
        path.join(folder, 'other.json'),
        JSON.stringify({label: 'other', exitCode: 1}),
      );
      const answers: Array<[RegExp, string]> = [
        [/actions\/runs\/100 --jq/, 'tonight\n'],
        [/issues\?labels=/, '21\tnightly red: other: the launch\n'],
        [/search\/issues/, '\n'],
        [/workflows\/ci\.yml\/runs/, ''],
        [/rate_limit/, '412\t1000\n'],
        [/^gh (issue|label) /, ''],
      ];
      /** What a night prints, and the writes it makes on GitHub. */
      function nightOf(apply: boolean): [string[], string[]] {
        const fake = fakeCommand(answers);
        const printed: string[] = [];
        judgeNight(
          {runId: '100', outcomes: folder, apply},
          new NightSources(fake.command, 'owner/repo'),
          REPOSITORY_ROOT,
          line => {
            printed.push(line);
          },
        );
        return [
          printed.sort(),
          fake.calls
            .filter(call => /^gh (issue|label) /.test(call.line))
            .map(call => call.line.split(' ').slice(0, 3).join(' ')),
        ];
      }
      const dryRun = nightOf(false);
      const applied = nightOf(true);
      writeFileSync(
        path.join(folder, 'ssh.json'),
        JSON.stringify({label: 'ssh', exitCode: 0}),
      );
      const quiet = nightOf(true);
      deepStrictEqual(
        [dryRun, applied[1], quiet[1]],
        [
          [
            [
              `create (${ENVIRONMENT_OWNER}): nightly red: ssh: ssh-core/zz.test.ts: c9-row`,
              'nightly-judge: 2 launch records, 2 actions (dry run)',
              "nightly-judge: 4 gh commands; the token's core limit has 412 of 1000 requests used this hour",
              'sighting on #21',
            ],
            [],
          ],
          ['gh label create', 'gh issue comment', 'gh issue create'],
          ['gh issue comment'],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('#5453: an earlier nightly whose outcomes cannot be read for another reason than none ends the night before it writes anything, and the night still prints its use of the API', () => {
    const folder = freshFolder('nightly-judge-test-');
    try {
      writeRedRow(folder);
      const fake = fakeCommand([
        [/actions\/runs\/100 --jq/, 'tonight\n'],
        [/issues\?labels=/, ''],
        [/search\/issues/, '\n'],
        [/workflows\/ci\.yml\/runs/, '99\tlast\n'],
        [
          /run download 99 /,
          failing(
            'error fetching artifacts: HTTP 403: API rate limit exceeded for installation.\n',
          ),
        ],
        [/rate_limit/, '1000\t1000\n'],
        [/^gh (issue|label) /, ''],
      ]);
      const printed: string[] = [];
      const thrown = thrownBy(() =>
        judgeNight(
          {runId: '100', outcomes: folder, apply: true},
          new NightSources(fake.command, 'owner/repo'),
          REPOSITORY_ROOT,
          line => {
            printed.push(line);
          },
        ),
      );
      deepStrictEqual(
        [
          thrown instanceof NightReadError,
          String((thrown as Error | undefined)?.message),
          fake.calls
            .filter(call => /^gh (issue|label) /.test(call.line))
            .map(call => call.line),
          printed,
        ],
        [
          true,
          'nightly-judge: the outcomes of run 99 could not be read: error fetching artifacts: HTTP 403: API rate limit exceeded for installation.',
          [],
          [
            "nightly-judge: 5 gh commands; the token's core limit has 1000 of 1000 requests used this hour",
          ],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('#4706: a wrong argument list prints the usage and exits 2', function () {
    // the row starts the program in a Node.js of its own, which a loaded machine may take seconds to begin (#5453)
    this.timeout(SPAWN_TIMEOUT);
    const result = spawnSync('node', ['tools/nightly-judge.ts', '--run'], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    });
    deepStrictEqual([result.status, result.stderr.trim()], [2, JUDGE_USAGE]);
  });
});

// The program starts gh by its name, and Node.js on Windows starts only an executable by a name, never the stand-in
// script below; the program runs on the nightly's Linux job alone (#5357).
describePosixClientPaths(
  'nightly-judge: the program on the job’s runner (#4706)',
  function () {
    // each row starts the program in a Node.js of its own, which a loaded machine may take seconds to begin (#5453)
    this.timeout(SPAWN_TIMEOUT);

    /**
     * The program's run of night 100 of a red launch `ssh`, its gh the stand-in `script` on the PATH, and without
     * GITHUB_REPOSITORY, as on a developer's machine: the program names the repository itself.
     */
    function programRun(script: readonly string[]): {
      status: number | null;
      stdout: string[];
      stderr: string[];
    } {
      const folder = freshFolder('nightly-judge-test-');
      try {
        const programs = path.join(folder, 'programs');
        const outcomes = path.join(folder, 'outcomes');
        mkdirSync(programs);
        mkdirSync(outcomes);
        writeFileSync(
          path.join(programs, 'gh'),
          ['#!/usr/bin/env node', ...script, ''].join('\n'),
          {mode: 0o755},
        );
        writeFileSync(
          path.join(outcomes, 'ssh.json'),
          JSON.stringify({label: 'ssh', exitCode: 1}),
        );
        const environment = Object.fromEntries(
          Object.entries({
            ...process.env,
            PATH: `${programs}${path.delimiter}${String(process.env.PATH)}`,
          }).filter(([name]) => name !== 'GITHUB_REPOSITORY'),
        );
        const result = spawnSync(
          'node',
          ['tools/nightly-judge.ts', '--run', '100', '--outcomes', outcomes],
          {
            cwd: REPOSITORY_ROOT,
            encoding: 'utf8',
            env: environment,
          },
        );
        return {
          status: result.status,
          stdout: result.stdout.trim().split('\n'),
          stderr: result.stderr.trim().split('\n'),
        };
      } finally {
        rmSync(folder, {recursive: true, force: true});
      }
    }

    it('#4706: the program reads the run through gh and git, and its dry run prints the plan of the outcomes folder', () => {
      const result = programRun([
        "if (process.argv.includes('.head_sha')) console.log('HEAD');",
      ]);
      deepStrictEqual(
        [result.status, result.stdout],
        [
          0,
          [
            'nightly-judge: 1 launch records, 1 actions (dry run)',
            `create (${ENVIRONMENT_OWNER}): nightly red: ssh: the launch`,
            "nightly-judge: 3 gh commands; the token's core limit could not be read",
          ],
        ],
      );
    });

    it('#5453: an earlier nightly that cannot be read ends the program with exit 1 and one line on standard error, after its use of the API', () => {
      const result = programRun([
        "const line = process.argv.slice(2).join(' ');",
        "if (line.includes('.head_sha')) console.log('HEAD');",
        "if (line.includes('workflows/ci.yml/runs')) console.log('99\\tlast');",
        "if (line.startsWith('run download')) { console.error('error fetching artifacts: HTTP 403: API rate limit exceeded for installation.'); process.exit(1); }",
      ]);
      deepStrictEqual(
        [result.status, result.stderr, result.stdout],
        [
          1,
          [
            'nightly-judge: the outcomes of run 99 could not be read: error fetching artifacts: HTTP 403: API rate limit exceeded for installation.',
          ],
          [
            "nightly-judge: 4 gh commands; the token's core limit could not be read",
          ],
        ],
      );
    });
  },
);
