/**
 * @fileoverview check-closing-known-reds: an entry whose issue the pull request closes is named, and a reading that
 * fails fails with its own message.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  closedIssues,
  closingCheck,
  closingCommand,
  closingProblems,
  CLOSING_USAGE,
  gitHubIssueAccess,
  type IssueAccess,
  numberOf,
  ACTIONS_LOGIN,
  REOPEN_MARKER,
  reopenClosedIssues,
  reopenComment,
} from './check-closing-known-reds.ts';
import type {KnownRed} from './known-reds.ts';

const ENTRY: KnownRed = {
  launch: 'containers-a',
  file: 'containers/open-folder.test.ts',
  title: 'a row',
  platform: 'linux',
  card: 2001,
  owner: 'someone',
  evidence: 42000,
  added: '2026-12-23',
};

/** A fetch that answers every request with `body` and `status`, and records each request's url, token and body. */
function answering(
  body: unknown,
  requests: Array<[string, string | undefined, unknown]> = [],
  status = 200,
): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string> | undefined;
    requests.push([
      url,
      headers?.Authorization,
      JSON.parse(init?.body as string) as unknown,
    ]);
    return Promise.resolve(new Response(JSON.stringify(body), {status}));
  }) as typeof fetch;
}

/** GraphQL's answer of a pull request that closes `issues`, each [number, repository]. */
function closing(
  issues: Array<[number, string]>,
  hasNextPage = false,
): unknown {
  return {
    data: {
      repository: {
        pullRequest: {
          closingIssuesReferences: {
            nodes: issues.map(([number, nameWithOwner]) => ({
              number,
              repository: {nameWithOwner},
            })),
            pageInfo: {hasNextPage},
          },
        },
      },
    },
  };
}

/** The message `promise` fails with, or a line saying it did not fail. */
async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'did not fail';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** `count` comments by `login`, each with the body `body`. */
function commentsPage(count: number, login: string, body: string): unknown[] {
  return Array.from({length: count}, () => ({user: {login}, body}));
}

/** An access whose closed issues are `closedIssues` and whose marked ones are `markedIssues`, recording each call. */
function fakeAccess(
  closedIssues: readonly number[],
  markedIssues: readonly number[],
  asked: string[],
): IssueAccess {
  return {
    closed(issue) {
      asked.push(`closed ${String(issue)}`);
      return Promise.resolve(closedIssues.includes(issue));
    },
    marked(issue) {
      asked.push(`marked ${String(issue)}`);
      return Promise.resolve(markedIssues.includes(issue));
    },
    reopen(issue) {
      asked.push(`reopen ${String(issue)}`);
      return Promise.resolve();
    },
    comment(issue, body) {
      asked.push(`comment ${String(issue)} ${body}`);
      return Promise.resolve();
    },
  };
}

/** Runs `body` with a folder whose tools/known-reds.json holds `entries`, and removes the folder after it. */
async function withList(
  entries: readonly KnownRed[],
  body: (root: string) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'closing-'));
  try {
    mkdirSync(path.join(root, 'tools'));
    writeFileSync(
      path.join(root, 'tools', 'known-reds.json'),
      JSON.stringify(entries),
    );
    await body(root);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

/** What the command line `commandLine` prints against the list of `root`, its output lines and then its error lines. */
async function linesOf(root: string, commandLine: string[]): Promise<string[]> {
  const report = await closingCommand(
    commandLine,
    'owner/repo',
    'secret',
    root,
    answering(closing([])),
  );
  return [...report.output, ...report.errors];
}

describe('check-closing-known-reds: a pull request that closes an issue removes its entries', () => {
  it('#5653: each entry whose issue the pull request closes is named with its issue, and no other entry is', () => {
    deepStrictEqual(
      closingProblems(
        [
          ENTRY,
          {...ENTRY, title: 'another row'},
          {...ENTRY, card: 2002, title: 'a row of an open issue'},
        ],
        new Set([2001, 3000]),
      ),
      [
        '#2001 is closed by this pull request: remove its entry for containers-a: containers/open-folder.test.ts: a row',
        '#2001 is closed by this pull request: remove its entry for containers-a: containers/open-folder.test.ts: another row',
      ],
    );
  });

  it('#5653: a pull request that closes no issue, or none that owns an entry, gives no problem', () => {
    deepStrictEqual(
      [
        closingProblems([ENTRY], new Set()),
        closingProblems([ENTRY], new Set([3000])),
        closingProblems([], new Set([2001])),
      ],
      [[], [], []],
    );
  });

  it("#5653: GitHub's reading is asked for the pull request's closing issues with the token, and only this repository's count", async () => {
    const requests: Array<[string, string | undefined, unknown]> = [];
    const closed = await closedIssues(
      'owner/repo',
      17,
      'secret',
      answering(
        closing([
          [2001, 'owner/repo'],
          [2001, 'other/repo'],
          [5, 'other/repo'],
          [2002, 'owner/repo'],
        ]),
        requests,
      ),
    );
    deepStrictEqual(
      [
        [...closed],
        requests.map(([url, token, body]) => [
          url,
          token,
          (body as {variables: unknown}).variables,
        ]),
      ],
      [
        [2001, 2002],
        [
          [
            'https://api.github.com/graphql',
            'Bearer secret',
            {owner: 'owner', name: 'repo', number: 17},
          ],
        ],
      ],
    );
  });

  it('#5653: with no token the reading is asked without one', async () => {
    const requests: Array<[string, string | undefined, unknown]> = [];
    await closedIssues('owner/repo', 17, '', answering(closing([]), requests));
    deepStrictEqual(
      requests.map(([, token]) => token),
      [undefined],
    );
  });

  it('#5653: a reading that fails, that GitHub refuses, that names no pull request or that fills its page fails with its own message', async () => {
    const answers: Array<[unknown, number]> = [
      [{}, 502],
      [{errors: [{message: 'one'}, {message: 'two'}]}, 200],
      [{data: {repository: {pullRequest: null}}}, 200],
      [closing([[2001, 'owner/repo']], true), 200],
    ];
    deepStrictEqual(
      await Promise.all(
        answers.map(([body, status]) =>
          failureOf(
            closedIssues(
              'owner/repo',
              17,
              'secret',
              answering(body, [], status),
            ),
          ),
        ),
      ),
      [
        'check-closing-known-reds: GitHub answered 502 for the issues pull request #17 of owner/repo closes',
        'check-closing-known-reds: GitHub refused the query of pull request #17 of owner/repo: one; two',
        'check-closing-known-reds: GitHub knows no pull request #17 of owner/repo',
        'check-closing-known-reds: pull request #17 of owner/repo closes more than 100 issues',
      ],
    );
  });

  it('#5653: the pull request is a positive whole number, and anything else gives the usage', async () => {
    const refused = [undefined, '', '0', '-3', '12a', '07', '1.5'];
    deepStrictEqual(
      [
        numberOf('5653'),
        await Promise.all(
          refused.map(argument =>
            failureOf(Promise.resolve().then(() => numberOf(argument))),
          ),
        ),
      ],
      [5653, refused.map(() => CLOSING_USAGE)],
    );
  });
  it('#5653: the whole check names the entries of the closed issue on standard error with code 1, and says what the pull request closes', async () => {
    await withList([ENTRY, {...ENTRY, card: 2002}], async root => {
      deepStrictEqual(
        [
          await closingCheck(
            '17',
            'owner/repo',
            'secret',
            root,
            answering(closing([[2001, 'owner/repo']])),
          ),
          await closingCheck(
            '18',
            'owner/repo',
            'secret',
            root,
            answering(closing([])),
          ),
        ],
        [
          {
            output: [
              'check-closing-known-reds: pull request #17 closes #2001; 1 known-reds entries name them',
            ],
            errors: [
              'check-closing-known-reds: #2001 is closed by this pull request: remove its entry for containers-a: containers/open-folder.test.ts: a row',
            ],
            code: 1,
          },
          {
            output: [
              'check-closing-known-reds: pull request #18 closes no issue; 0 known-reds entries name them',
            ],
            errors: [],
            code: 0,
          },
        ],
      );
    });
  });

  it('#5653: the whole check ends with code 1 and the one message of a bad argument or a failed reading', async () => {
    deepStrictEqual(
      [
        await closingCheck(undefined, 'owner/repo', 'secret', tmpdir()),
        await closingCheck(
          '17',
          'owner/repo',
          'secret',
          tmpdir(),
          answering({}, [], 502),
        ),
      ],
      [
        {output: [], errors: [CLOSING_USAGE], code: 1},
        {
          output: [],
          errors: [
            'check-closing-known-reds: GitHub answered 502 for the issues pull request #17 of owner/repo closes',
          ],
          code: 1,
        },
      ],
    );
  });
  it('#5674: a closed issue that entries name is opened again and gets one comment listing them, and an open one is left alone', async () => {
    const asked: string[] = [];
    const entries = [
      ENTRY,
      {...ENTRY, title: 'another row', platform: 'windows' as const},
      {...ENTRY, card: 2002, title: 'a row of an open issue'},
    ];
    deepStrictEqual(
      [await reopenClosedIssues(entries, fakeAccess([2001], [], asked)), asked],
      [
        [
          'check-closing-known-reds: #2001 was closed while 2 known-reds entries name it: opened again, with the entries in a comment',
        ],
        [
          'closed 2001',
          'marked 2001',
          'reopen 2001',
          `comment 2001 ${reopenComment(2001, entries.slice(0, 2))}`,
          'closed 2002',
        ],
      ],
    );
  });

  it('#5674: an issue closed again after its marked comment is opened again with no second comment', async () => {
    const asked: string[] = [];
    deepStrictEqual(
      [
        await reopenClosedIssues([ENTRY], fakeAccess([2001], [2001], asked)),
        asked,
      ],
      [
        [
          'check-closing-known-reds: #2001 was closed while 1 known-reds entries name it: opened again, its comment there already',
        ],
        ['closed 2001', 'marked 2001', 'reopen 2001'],
      ],
    );
  });

  it('#5674: with every named issue open, or no entry at all, nothing is written and one line says none was closed', async () => {
    const asked: string[] = [];
    deepStrictEqual(
      [
        await reopenClosedIssues([ENTRY], fakeAccess([], [], asked)),
        await reopenClosedIssues([], fakeAccess([2001], [], asked)),
        asked,
      ],
      [
        [
          'check-closing-known-reds: none of the 1 issues the known-reds entries name is closed',
        ],
        [
          'check-closing-known-reds: none of the 0 issues the known-reds entries name is closed',
        ],
        ['closed 2001'],
      ],
    );
  });

  it('#5674: the comment starts with the marker, says why the issue is open again and how it closes, and names each entry with its platform', () => {
    deepStrictEqual(reopenComment(2001, [ENTRY]).split('\n'), [
      REOPEN_MARKER,
      'This issue was closed while tools/known-reds.json on main still lists 1 entry for it, so it is open again (decisions 12e6ca7, 187083b). It closes with the pull request that deletes them, whose body says `Closes #2001`:',
      '',
      '- containers-a: containers/open-folder.test.ts: a row (linux)',
    ]);
  });

  it("#5674: GitHub's access reads the state, pages through the comments for the job's own marker, and writes the state and the comment", async () => {
    const requests: Array<[string, string, unknown]> = [];
    const answers: Record<string, unknown> = {
      'issues/7': {state: 'closed'},
      'issues/8': {state: 'open'},
      'issues/7/comments?per_page=100&page=1': commentsPage(
        100,
        'someone',
        REOPEN_MARKER,
      ),
      'issues/7/comments?per_page=100&page=2': commentsPage(
        1,
        ACTIONS_LOGIN,
        `x ${REOPEN_MARKER}`,
      ),
      'issues/8/comments?per_page=100&page=1': commentsPage(
        3,
        ACTIONS_LOGIN,
        'no marker',
      ),
    };
    const fetchUrl = ((url: string, init?: RequestInit) => {
      const route = url.replace('https://api.github.com/repos/owner/repo/', '');
      requests.push([
        init?.method ?? 'GET',
        route,
        init?.body === undefined
          ? undefined
          : (JSON.parse(init.body as string) as unknown),
      ]);
      return Promise.resolve(
        new Response(JSON.stringify(answers[route] ?? {})),
      );
    }) as typeof fetch;
    const access = gitHubIssueAccess('owner/repo', 'secret', fetchUrl);
    const read = [
      await access.closed(7),
      await access.closed(8),
      await access.marked(7),
      await access.marked(8),
    ];
    await access.reopen(7);
    await access.comment(7, 'text');
    deepStrictEqual(
      [
        read,
        requests.map(([method, route]) => `${method} ${route}`),
        requests.slice(-2).map(([, , body]) => body),
      ],
      [
        [true, false, true, false],
        [
          'GET issues/7',
          'GET issues/8',
          'GET issues/7/comments?per_page=100&page=1',
          'GET issues/7/comments?per_page=100&page=2',
          'GET issues/8/comments?per_page=100&page=1',
          'PATCH issues/7',
          'POST issues/7/comments',
        ],
        [{state: 'open'}, {body: 'text'}],
      ],
    );
  });

  it('#5674: the command line picks the pull request check or the scheduled run, and a failed write or a wrong command line ends with code 1 and its own message', async () => {
    await withList([ENTRY], async root => {
      const closedThenRefused = ((url: string, init?: RequestInit) =>
        Promise.resolve(
          init?.method === 'PATCH'
            ? new Response('{}', {status: 403})
            : new Response(
                url.endsWith('/issues/2001') ? '{"state":"closed"}' : '[]',
              ),
        )) as typeof fetch;
      deepStrictEqual(
        [
          await linesOf(root, ['17']),
          await closingCommand(
            ['--reopen'],
            'owner/repo',
            'secret',
            root,
            closedThenRefused,
          ),
          await linesOf(root, ['--reopen', '17']),
          await linesOf(root, []),
        ],
        [
          [
            'check-closing-known-reds: pull request #17 closes no issue; 0 known-reds entries name them',
          ],
          {
            output: [],
            errors: [
              'check-closing-known-reds: GitHub answered 403 for PATCH issues/2001',
            ],
            code: 1,
          },
          [CLOSING_USAGE],
          [CLOSING_USAGE],
        ],
      );
    });
  });
});
