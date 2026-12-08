import {deepStrictEqual, rejects} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {CloneTrustAnswer} from '../../src/volumes/clone-command.ts';
import {
  clonePullRequestInUniqueVolume,
  type PullRequestCommandPorts,
} from '../../src/volumes/clone-pull-request.ts';
import {volumeTargetOf} from '../../src/volumes/volume-payload.ts';
import {trustPortsOf} from './clone-trust.fixture.ts';

/** How a scene's ports answer. */
interface Answers {
  accepted: boolean;
  trust: CloneTrustAnswer;
  engineReady: boolean;
  typed: string | undefined;
  /** The status the API answers each lookup with, anonymous first and then signed in. */
  statuses: number[];
  headRepository: boolean;
  /** The status of the head repository's own lookup. */
  headStatus: number;
  signIn: 'granted' | 'declined';
  currentRepository: string | undefined;
  /** Where the base repository is cloned from. */
  cloneBase: string;
}

/** Runs the command over ports that answer as `changes` says, and gives what it did, in order. */
async function runWith(
  changes: Partial<Answers> = {},
  sink = new MemorySink(),
): Promise<string[]> {
  const answers: Answers = {
    accepted: true,
    trust: 'gotIt',
    engineReady: true,
    typed: 'https://github.com/octo/Hello-World/pull/1',
    statuses: [200],
    headRepository: true,
    headStatus: 200,
    signIn: 'granted',
    currentRepository: undefined,
    cloneBase: 'https://github.com',
    ...changes,
  };
  const calls: string[] = [];
  const statuses = [...answers.statuses];
  const ports: PullRequestCommandPorts = {
    cloneBase: answers.cloneBase,
    trust: trustPortsOf(answers, calls),
    engineReady: () => {
      calls.push('engine');
      return Promise.resolve(answers.engineReady);
    },
    askUrl: () => {
      calls.push('ask');
      return Promise.resolve(answers.typed);
    },
    invalidUrl: text => {
      calls.push(`invalid ${text}`);
      return Promise.resolve();
    },
    headInaccessible: () => {
      calls.push('headInaccessible');
      return Promise.resolve();
    },
    lookup: {
      apiBase: 'https://api.test',
      timeoutSignal: () => new AbortController().signal,
      get: url => {
        const token = url.includes('/pulls/') ? 'pull' : 'head';
        calls.push(`get ${token}`);
        const status =
          token === 'pull' ? (statuses.shift() ?? 404) : answers.headStatus;
        return Promise.resolve({
          status,
          body: {
            number: 1,
            head: {
              ref: 'topic',
              repo: answers.headRepository
                ? {
                    full_name: 'f/r',
                    owner: {login: 'f'},
                    clone_url: 'https://github.com/f/r.git',
                  }
                : null,
            },
          },
        });
      },
      signIn: () => {
        calls.push('signIn');
        return answers.signIn === 'granted'
          ? Promise.resolve('token')
          : Promise.reject(new Error('User did not consent to login.'));
      },
    },
    currentRepository: () => answers.currentRepository,
    engine: () => ({context: 'ctx1'}),
    reload: uri => {
      const payload = /dev-container\+([0-9a-f]+)\//.exec(uri)?.[1] ?? '';
      calls.push(`reload ${JSON.stringify(volumeTargetOf(payload))}`);
      return Promise.resolve();
    },
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  await clonePullRequestInUniqueVolume(ports, new AbortController().signal);
  return calls;
}

/** What the payload of a reload for a pull request of `Hello-World` holds, for the segment as typed. */
function reloadFor(
  typed: string,
  segment: string,
  cloneBase = 'https://github.com',
): string {
  return `reload ${JSON.stringify({
    kind: 'volume',
    repositoryPath: typed,
    volumeName: '__UNIQUE__',
    folder: 'Hello-World',
    cloneInfo: {
      urlToClone: `${cloneBase}/octo/Hello-World`,
      pullRequestId: segment,
      pullRequest: {
        number: 1,
        baseOwner: 'octo',
        baseName: 'Hello-World',
        head: {
          kind: 'fork',
          login: 'f',
          cloneUrl: 'https://github.com/f/r.git',
          branch: 'topic',
        },
      },
    },
    inspectVolume: false,
    context: 'ctx1',
  })}`;
}

describe('Clone GitHub Pull Request in Container Volume, before the reload (F-0703, card #1975)', () => {
  it('F-0703 AC-2, AC-20: the trust dialog and the engine check come before the input box, and "Got It" is remembered', async () => {
    deepStrictEqual((await runWith({accepted: false})).slice(0, 4), [
      'trust',
      'remember',
      'engine',
      'ask',
    ]);
  });

  it('F-0703 AC-2: a trust dialog that is cancelled, or a Learn More, ends the command before the engine check and the box', async () => {
    deepStrictEqual(
      [
        await runWith({accepted: false, trust: 'cancel'}),
        await runWith({accepted: false, trust: 'learnMore'}),
        await runWith({engineReady: false}),
      ],
      [['trust'], ['trust', 'learnMore'], ['engine']],
    );
  });

  it('F-0703 AC-3, AC-14: an input box that is closed ends the command with nothing else', async () => {
    deepStrictEqual(await runWith({typed: undefined}), ['engine', 'ask']);
  });

  it('F-0703 AC-5, 7.E2: a text that passed the live check and does not continue /pull/<something> shows S212 with the text as typed and ends', async () => {
    deepStrictEqual(await runWith({typed: ' https://github.com/o/r '}), [
      'engine',
      'ask',
      'invalid  https://github.com/o/r ',
    ]);
  });

  it('F-0703 AC-7, AC-25, BR-2: an anonymous resolve reloads at once, the label text the typed text and the segment as typed', async () => {
    deepStrictEqual(
      [
        await runWith({typed: 'https://github.com/octo/Hello-World/pull/1abc'}),
        await runWith({typed: 'github.com/octo/Hello-World/pull/1/files'}),
      ],
      [
        [
          'engine',
          'ask',
          'get pull',
          reloadFor('https://github.com/octo/Hello-World/pull/1abc', '1abc'),
        ],
        [
          'engine',
          'ask',
          'get pull',
          reloadFor('github.com/octo/Hello-World/pull/1/files', '1'),
        ],
      ],
    );
  });

  it('F-0703 BR-3: the base repository is cloned from the base the ports name, the typed text and the label unchanged', async () => {
    const typed = 'https://github.com/octo/Hello-World/pull/1';
    deepStrictEqual(
      await runWith({typed, cloneBase: 'http://downloads:1/git'}),
      [
        'engine',
        'ask',
        'get pull',
        reloadFor(typed, '1', 'http://downloads:1/git'),
      ],
    );
  });

  it('F-0703 AC-6, AC-23: an anonymous lookup that doesn’t resolve signs in before anything reloads', async () => {
    deepStrictEqual(await runWith({statuses: [404, 200]}), [
      'engine',
      'ask',
      'get pull',
      'signIn',
      'get pull',
      'get head',
      reloadFor('https://github.com/octo/Hello-World/pull/1', '1'),
    ]);
  });

  it('F-0703 AC-6, 7.E3: a declined sign-in rejects, so the editor shows the command’s own failure, with no reload', async () => {
    await rejects(
      runWith({statuses: [404], signIn: 'declined'}),
      /User did not consent to login\./,
    );
  });

  it('F-0703 7.E3: the session’s token is never logged', async () => {
    const sink = new MemorySink();
    await runWith({statuses: [404, 404]}, sink);
    deepStrictEqual(
      sink.lines.filter(line => line.message.includes('token')),
      [],
    );
  });

  it('F-0703 AC-6, 7.E3: a pull request the signed-in lookup can’t find shows S212 and reloads nothing', async () => {
    deepStrictEqual(await runWith({statuses: [404, 404]}), [
      'engine',
      'ask',
      'get pull',
      'signIn',
      'get pull',
      'invalid https://github.com/octo/Hello-World/pull/1',
    ]);
  });

  it('F-0703 AC-17, 7.E4: a head repository the session can’t read shows S051 before any reload', async () => {
    deepStrictEqual(await runWith({statuses: [404, 200], headStatus: 403}), [
      'engine',
      'ask',
      'get pull',
      'signIn',
      'get pull',
      'get head',
      'headInaccessible',
    ]);
  });

  it('F-0703 AC-24: a window that is the clone of this very text does nothing at all, not even the lookup', async () => {
    deepStrictEqual(
      await runWith({
        currentRepository: 'https://github.com/octo/Hello-World/pull/1',
      }),
      ['engine', 'ask'],
    );
  });

  it('F-0703 AC-4: a repository name that can’t be a folder shows S212', async () => {
    deepStrictEqual(await runWith({typed: 'github.com/octo/../pull/1'}), [
      'engine',
      'ask',
      'invalid github.com/octo/../pull/1',
    ]);
  });
});
