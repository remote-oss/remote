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
  closingProblems,
  CLOSING_USAGE,
  pullNumberOf,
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
        pullNumberOf('5653'),
        await Promise.all(
          refused.map(argument =>
            failureOf(Promise.resolve().then(() => pullNumberOf(argument))),
          ),
        ),
      ],
      [5653, refused.map(() => CLOSING_USAGE)],
    );
  });
  it('#5653: the whole check names the entries of the closed issue on standard error with code 1, and says what the pull request closes', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'closing-'));
    try {
      mkdirSync(path.join(root, 'tools'));
      writeFileSync(
        path.join(root, 'tools', 'known-reds.json'),
        JSON.stringify([ENTRY, {...ENTRY, card: 2002}]),
      );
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
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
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
});
