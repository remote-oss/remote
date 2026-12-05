import {deepStrictEqual, rejects} from 'node:assert';
import {
  githubApiOf,
  githubCloneBaseOf,
  lookupPullRequest,
  type PullRequestLookupPorts,
} from '../../src/volumes/pull-request-lookup.ts';

/** A GitHub that answers each URL with its status and body, recording what it was asked and with which token. */
function github(
  answers: Record<string, {status: number; body?: unknown}>,
  signIn: () => Promise<string> = () => Promise.resolve('session-token'),
) {
  const asked: Array<[string, string | undefined]> = [];
  const ports: PullRequestLookupPorts = {
    apiBase: 'https://api.test',
    timeoutSignal: () => new AbortController().signal,
    get: (url, token) => {
      asked.push([url.replace('https://api.test/repos/', ''), token]);
      const path = url.replace('https://api.test/repos/', '');
      const answer = answers[token === undefined ? path : `${path} (session)`];
      return Promise.resolve({
        status: answer?.status ?? 404,
        body: answer?.body,
      });
    },
    signIn: async () => {
      asked.push(['sign-in', undefined]);
      return signIn();
    },
  };
  return {ports, asked};
}

const REPOSITORY = {owner: 'octo', name: 'Hello-World'};
const SIGNAL = new AbortController().signal;
const FORK = {
  full_name: 'fork/Hello-World',
  owner: {login: 'fork'},
  clone_url: 'https://github.com/fork/Hello-World.git',
};
const PULL = {number: 1, head: {ref: 'topic', repo: FORK}};
const CHECKOUT = {
  number: 1,
  baseOwner: 'octo',
  baseName: 'Hello-World',
  head: {
    kind: 'fork',
    login: 'fork',
    cloneUrl: 'https://github.com/fork/Hello-World.git',
    branch: 'topic',
  },
};

describe('the lookup of a pull request (F-0703 5.0 step 6, card #1975)', () => {
  it('F-0703 AC-5, BR-1: the segment goes to the API as typed, so 1abc and 1.5 resolve what the API resolves, with no sign-in', async () => {
    const {ports, asked} = github({
      'octo/Hello-World/pulls/1abc': {status: 200, body: PULL},
      'octo/Hello-World/pulls/1.5': {status: 200, body: PULL},
    });
    const outcomes = [
      await lookupPullRequest(ports, REPOSITORY, '1abc', SIGNAL),
      await lookupPullRequest(ports, REPOSITORY, '1.5', SIGNAL),
    ];
    deepStrictEqual(
      [outcomes, asked],
      [
        [
          {kind: 'found', pullRequest: CHECKOUT},
          {kind: 'found', pullRequest: CHECKOUT},
        ],
        [
          ['octo/Hello-World/pulls/1abc', undefined],
          ['octo/Hello-World/pulls/1.5', undefined],
        ],
      ],
    );
  });

  it('F-0703 AC-6, 7.E3: a segment the anonymous lookup does not resolve asks for the editor’s session and repeats the lookup with it', async () => {
    const {ports, asked} = github({
      'octo/Hello-World/pulls/7 (session)': {status: 200, body: PULL},
      'fork/Hello-World (session)': {status: 200},
    });
    const outcome = await lookupPullRequest(ports, REPOSITORY, '7', SIGNAL);
    deepStrictEqual(
      [outcome.kind, asked.map(([url]) => url)],
      [
        'found',
        [
          'octo/Hello-World/pulls/7',
          'sign-in',
          'octo/Hello-World/pulls/7',
          'fork/Hello-World',
        ],
      ],
    );
  });

  it('F-0703 AC-6, 7.E3: abc, 0, -1, a 30-digit number, an unknown number and an unreachable GitHub each lead to the sign-in, and one that stays unresolved is not found', async () => {
    const segments = [
      'abc',
      '0',
      '-1',
      '123456789012345678901234567890',
      '999999',
    ];
    const outcomes = [];
    for (const segment of segments) {
      const {ports, asked} = github({});
      outcomes.push([
        (await lookupPullRequest(ports, REPOSITORY, segment, SIGNAL)).kind,
        asked.filter(([url]) => url === 'sign-in').length,
      ]);
    }
    deepStrictEqual(
      outcomes,
      segments.map(() => ['notFound', 1]),
    );
  });

  it('F-0703 AC-6, 7.E3: declining the sign-in rejects, so the editor shows the command’s failure', async () => {
    const {ports} = github({}, () =>
      Promise.reject(new Error('User did not consent to login.')),
    );
    await rejects(
      lookupPullRequest(ports, REPOSITORY, '999999', SIGNAL),
      /User did not consent to login\./,
    );
  });

  it('F-0703 BR-4: the base repository is spelled as GitHub spells it, and a head in it is the same repository', async () => {
    const {ports} = github({
      'octo/Hello-World/pulls/4': {
        status: 200,
        body: {
          number: 4,
          head: {ref: 'topic', repo: {...FORK, full_name: 'Octo/hello-world'}},
          base: {repo: {name: 'hello-world', owner: {login: 'Octo'}}},
        },
      },
    });
    deepStrictEqual(await lookupPullRequest(ports, REPOSITORY, '4', SIGNAL), {
      kind: 'found',
      pullRequest: {
        number: 4,
        baseOwner: 'Octo',
        baseName: 'hello-world',
        head: {kind: 'same', branch: 'topic'},
      },
    });
  });

  it('F-0703 7.E3, card #1975: each request is bounded by 30 s on the clock: a request still waiting then counts as failed, so the sign-in follows and the lookup ends not found', async () => {
    const clock = new AbortController();
    const asked: number[] = [];
    const ports: PullRequestLookupPorts = {
      apiBase: 'https://api.test',
      timeoutSignal: milliseconds => {
        asked.push(milliseconds);
        return clock.signal;
      },
      get: (...given) =>
        new Promise(resolve => {
          const signal = given[2];
          function failed(): void {
            resolve({status: 0, body: undefined});
          }
          if (signal.aborted) {
            failed();
          }
          signal.addEventListener('abort', failed);
        }),
      signIn: () => {
        clock.abort();
        return Promise.resolve('session-token');
      },
    };
    const lookup = lookupPullRequest(ports, REPOSITORY, '1', SIGNAL);
    clock.abort();
    deepStrictEqual(
      [await lookup, [...new Set(asked)]],
      [{kind: 'notFound'}, [30_000]],
    );
  });

  it('F-0703 AC-17, 7.E4: a head repository the session can’t read is headInaccessible; a missing head repository is found', async () => {
    const forbidden = github({
      'octo/Hello-World/pulls/2 (session)': {status: 200, body: PULL},
      'fork/Hello-World (session)': {status: 403},
    });
    const gone = github({
      'octo/Hello-World/pulls/3 (session)': {
        status: 200,
        body: {number: 3, head: {repo: null}},
      },
    });
    deepStrictEqual(
      [
        (await lookupPullRequest(forbidden.ports, REPOSITORY, '2', SIGNAL))
          .kind,
        (await lookupPullRequest(gone.ports, REPOSITORY, '3', SIGNAL)).kind,
      ],
      ['headInaccessible', 'found'],
    );
  });

  it('F-0703 BR-1: the owner, the repository and the segment are each one path part of the request', async () => {
    const {ports, asked} = github({});
    await lookupPullRequest(
      ports,
      {owner: 'a b', name: 'r?x'},
      '1/../x#y',
      SIGNAL,
    );
    deepStrictEqual(asked[0], ['a%20b/r%3Fx/pulls/1%2F..%2Fx%23y', undefined]);
  });

  it('F-0703 BR-3: the harness’s git host is the clone base only while its switch is on', () => {
    deepStrictEqual(
      [
        githubCloneBaseOf({}),
        githubCloneBaseOf({REMOTE_OSS_GITHUB_CLONE: 'http://127.0.0.1:1/git'}),
        githubCloneBaseOf({
          REMOTE_OSS_ACCEPTANCE: '1',
          REMOTE_OSS_GITHUB_CLONE: 'http://127.0.0.1:1/git',
        }),
      ],
      ['https://github.com', 'https://github.com', 'http://127.0.0.1:1/git'],
    );
  });

  it('F-0703 S1: the harness’s stand-in is used only while its switch is on', () => {
    deepStrictEqual(
      [
        githubApiOf({}),
        githubApiOf({REMOTE_OSS_GITHUB_API: 'http://127.0.0.1:1'}),
        githubApiOf({
          REMOTE_OSS_ACCEPTANCE: '1',
          REMOTE_OSS_GITHUB_API: 'http://127.0.0.1:1',
        }),
      ],
      [
        'https://api.github.com',
        'https://api.github.com',
        'http://127.0.0.1:1',
      ],
    );
  });
});
