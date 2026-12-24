import {deepStrictEqual} from 'node:assert';
import type {
  CredentialRun,
  DockerOperation,
  DockerRequestOperation,
} from '../../src/relays/credential-relay.ts';
import {
  answerDockerCredential,
  dockerConfigurationOf,
  hasCredentialSource,
  NOT_FOUND_TEXT,
} from '../../src/relays/docker-credential-relay.ts';

const NEVER = new AbortController().signal;

/** A helper's answer for a request, or nothing when no such program is on the host's `PATH`. */
type HelperAnswer = CredentialRun | undefined;

/** The Docker end over a configuration text, with the helpers it ran, in order, and a helper's answer. */
function endOf(
  configuration: unknown,
  helper: HelperAnswer,
  found = helper !== undefined,
) {
  const helpersRun: Array<[string, DockerOperation, string]> = [];
  const helpersAsked: string[] = [];
  const text =
    typeof configuration === 'string'
      ? configuration
      : JSON.stringify(configuration);
  return {
    helpersRun,
    helpersAsked,
    answer: (operation: DockerRequestOperation, input: string) =>
      answerDockerCredential(
        {
          readConfiguration: () =>
            Promise.resolve(configuration === undefined ? undefined : text),
          runHelper: (name, helperOperation, request) => {
            helpersRun.push([name, helperOperation, request]);
            return Promise.resolve(helper);
          },
          helperFound: name => {
            helpersAsked.push(name);
            return Promise.resolve(found);
          },
        },
        operation,
        input,
        NEVER,
      ),
  };
}

const FOUND: CredentialRun = {
  status: 0,
  stdout: '{"ServerURL":"r","Username":"u","Secret":"s"}',
  stderr: '',
};

const AUTH = Buffer.from('user:pass:word').toString('base64');

describe('the usable credential sources of the host’s Docker configuration (F-1005 BR-1, card #5712)', () => {
  it('F-1005 AC-26 to AC-28: a non-empty credsStore, a credHelpers entry with a non-empty name and an auths entry with a non-empty auth each count', () => {
    deepStrictEqual(
      [
        {credsStore: 'desktop'},
        {credHelpers: {'r.example': 'pass'}},
        {auths: {'r.example': {auth: AUTH}}},
      ].map(configuration =>
        hasCredentialSource(
          dockerConfigurationOf(JSON.stringify(configuration)),
        ),
      ),
      [true, true, true],
    );
  });

  it('F-1005 AC-28: an absent, empty, malformed or non-object configuration, and every shape without a usable source, count for nothing', () => {
    const shapes: Array<string | undefined> = [
      undefined,
      '',
      '{',
      '[]',
      'null',
      '"credsStore"',
      '{}',
      '{"credsStore": ""}',
      '{"credsStore": 5}',
      '{"credHelpers": {}}',
      '{"credHelpers": {"r.example": ""}}',
      '{"credHelpers": {"r.example": 5}}',
      '{"credHelpers": []}',
      '{"auths": {}}',
      '{"auths": {"r.example": {}}}',
      '{"auths": {"r.example": {"auth": ""}}}',
      '{"auths": {"r.example": {"identitytoken": "t"}}}',
      '{"auths": {"r.example": {"username": "u", "password": "p"}}}',
      '{"auths": {"r.example": null}}',
      '{"auths": {"r.example": 5}}',
      '{"auths": []}',
      '{"other": {"credsStore": "desktop"}}',
    ];
    deepStrictEqual(
      shapes.map(text => hasCredentialSource(dockerConfigurationOf(text))),
      shapes.map(() => false),
    );
  });
});

describe('the Docker credential relay’s host end (F-1005 BR-13, AC-18, card #5712)', () => {
  it('F-1005 AC-18: a registry’s credHelpers entry names the helper before credsStore, and the helper gets the subcommand and the request', async () => {
    const end = endOf(
      {credsStore: 'store', credHelpers: {'r.example': 'special'}},
      FOUND,
    );
    deepStrictEqual(
      [await end.answer('get', 'r.example\n'), end.helpersRun],
      [FOUND, [['special', 'get', 'r.example\n']]],
    );
  });

  it('F-1005 AC-18: a registry with no credHelpers entry goes to credsStore, and a server URL matches a registry by its host name', async () => {
    const end = endOf(
      {credsStore: 'store', credHelpers: {'r.example': 'special'}},
      FOUND,
    );
    await end.answer('get', 'https://other.example/v1/');
    await end.answer('get', 'https://r.example/v2/');
    deepStrictEqual(
      end.helpersRun.map(([name]) => name),
      ['store', 'special'],
    );
  });

  it('F-1005 AC-18: erase and store name the helper from their registry, store from the ServerURL of its JSON, and list from credsStore', async () => {
    const end = endOf(
      {credsStore: 'store', credHelpers: {'r.example': 'special'}},
      FOUND,
    );
    await end.answer('erase', 'r.example');
    await end.answer('store', JSON.stringify({ServerURL: 'r.example'}));
    await end.answer('store', 'not json');
    await end.answer('store', '{"ServerURL": 5}');
    await end.answer('store', 'null');
    await end.answer('list', '');
    deepStrictEqual(
      end.helpersRun.map(([name, operation]) => `${name} ${operation}`),
      [
        'special erase',
        'special store',
        'store store',
        'store store',
        'store store',
        'store list',
      ],
    );
  });

  it('F-1005 AC-18: the helper’s own answer is passed on, a missing credential included', async () => {
    const missing: CredentialRun = {
      status: 1,
      stdout: NOT_FOUND_TEXT,
      stderr: '',
    };
    const end = endOf({credsStore: 'store'}, missing);
    deepStrictEqual(await end.answer('get', 'r.example'), missing);
  });

  it('F-1005 AC-44: a helper that is not on the host’s PATH is a failure that names its program, with exit status 1', async () => {
    const end = endOf({credsStore: 'missing'}, undefined);
    deepStrictEqual(await end.answer('list', ''), {
      status: 1,
      stdout:
        "Docker credential helper 'docker-credential-missing' not found: write EPIPE.",
      stderr: '',
    });
  });

  it('F-1005 AC-44 (c5952-other-named): other with a credsStore whose program is not found answers the failure that names it, as list does, and runs no helper', async () => {
    const end = endOf(
      {credsStore: 'absent-prog', credHelpers: {'r.example': 'pass'}},
      undefined,
    );
    const answered = await end.answer('other', 'ignored');
    const helpersAsked = [...end.helpersAsked];
    const helpersRun = [...end.helpersRun];
    deepStrictEqual(
      [answered, helpersAsked, helpersRun, await end.answer('list', '')],
      [
        {
          status: 1,
          stdout:
            "Docker credential helper 'docker-credential-absent-prog' not found: write EPIPE.",
          stderr: '',
        },
        ['absent-prog'],
        [],
        answered,
      ],
    );
  });

  it('F-1005 AC-44 (c5952-other-found): other with a credsStore whose program is found, or with none named, answers that only get, store, erase and list are passed, and runs no helper', async () => {
    const found = endOf({credsStore: 'desktop'}, FOUND);
    const none = endOf({auths: {'r.example': {auth: AUTH}}}, undefined);
    const text = {
      status: 1,
      stdout:
        'the host passes only get, store, erase and list to its credential helper',
      stderr: '',
    };
    deepStrictEqual(
      [
        await found.answer('other', ''),
        await none.answer('other', ''),
        found.helpersAsked,
        none.helpersAsked,
        found.helpersRun,
        none.helpersRun,
      ],
      [text, text, ['desktop'], [], [], []],
    );
  });

  it('F-1005 BR-13: a helper that ended with no status is a failure that names its program, with exit status 1', async () => {
    const end = endOf(
      {credsStore: 'slow'},
      {status: null, stdout: 'partial', stderr: ''},
    );
    deepStrictEqual(await end.answer('get', 'r.example'), {
      status: 1,
      stdout:
        "Docker credential helper 'docker-credential-slow' did not answer.",
      stderr: '',
    });
  });

  it('F-1005 AC-27: with neither helper source, get answers from the auths entry of the registry, split at the first colon', async () => {
    const end = endOf({auths: {'https://r.example/v1/': {auth: AUTH}}}, FOUND);
    deepStrictEqual(
      [await end.answer('get', 'r.example'), end.helpersRun],
      [
        {
          status: 0,
          stdout: JSON.stringify({
            ServerURL: 'https://r.example/v1/',
            Username: 'user',
            Secret: 'pass:word',
          }),
          stderr: '',
        },
        [],
      ],
    );
  });

  it('F-1005 AC-15: with neither helper source and no matching auths entry, or one that holds no colon, get answers that no credential was found with status 1', async () => {
    const colonless = Buffer.from('nocolon').toString('base64');
    const end = endOf(
      {auths: {'r.example': {auth: AUTH}, 'no.colon': {auth: colonless}}},
      FOUND,
    );
    const notFound = {status: 1, stdout: NOT_FOUND_TEXT, stderr: ''};
    deepStrictEqual(
      [
        await end.answer('get', 'other.example'),
        await end.answer('get', 'no.colon'),
      ],
      [notFound, notFound],
    );
  });

  it('F-1005 BR-13: with neither helper source, list names each auths registry with its user, and store and erase fail with status 1 and change nothing', async () => {
    const end = endOf({auths: {'r.example': {auth: AUTH}}}, FOUND);
    deepStrictEqual(
      [
        await end.answer('list', ''),
        await end.answer('store', '{"ServerURL":"r.example"}'),
        await end.answer('erase', 'r.example'),
        end.helpersRun,
      ],
      [
        {status: 0, stdout: '{"r.example":"user"}', stderr: ''},
        {
          status: 1,
          stdout: 'the host has no credential helper to keep this',
          stderr: '',
        },
        {
          status: 1,
          stdout: 'the host has no credential helper to keep this',
          stderr: '',
        },
        [],
      ],
    );
  });

  it('F-1005 AC-28: with no configuration at all, get answers that no credential was found with status 1', async () => {
    deepStrictEqual(await endOf(undefined, FOUND).answer('get', 'r.example'), {
      status: 1,
      stdout: NOT_FOUND_TEXT,
      stderr: '',
    });
  });
});
