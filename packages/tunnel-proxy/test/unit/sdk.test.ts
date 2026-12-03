import {deepStrictEqual} from 'node:assert';
import {PassThrough} from 'node:stream';
import type {RelayTunnel} from 'lib-tunnels';
import {type LegClient, sdkLegs} from '../../src/sdk.ts';

const TUNNEL: RelayTunnel = {
  tunnelId: 'abc123',
  clusterId: 'local',
  endpoints: [{clientRelayUri: 'wss://relay/x'}],
};

/** What a fake client was asked: its connects' tokens and whether it was disposed. */
interface Made {
  tokens: string[];
  disposed: boolean;
}

/**
 * A factory of fake clients whose connects, in order, take `failures`' next entry: an error they reject with, or
 * `undefined` to connect after a turn, as every connect does once the list is used up. It keeps what each client was
 * asked.
 */
function factoryOf(failures: Array<Error | undefined> = []): {
  made: Made[];
  newClient: () => LegClient;
} {
  const made: Made[] = [];
  return {
    made,
    newClient: () => {
      const record: Made = {tokens: [], disposed: false};
      made.push(record);
      const client = {
        acceptLocalConnectionsForForwardedPorts: true,
        connect: async (tunnel: {accessTokens?: {connect?: string}}) => {
          record.tokens.push(tunnel.accessTokens?.connect ?? '');
          await new Promise(setImmediate);
          const failure = failures.shift();
          if (failure !== undefined) {
            throw failure;
          }
        },
        dispose: () => {
          record.disposed = true;
          return Promise.resolve();
        },
        waitForForwardedPort: () => Promise.resolve(),
        connectToForwardedPort: () => Promise.resolve(new PassThrough()),
      };
      return client;
    },
  };
}

describe("the proxy's legs over the dev tunnels SDK", () => {
  it('makes one client for two streams of one tunnel asked at once', async () => {
    const {made, newClient} = factoryOf();
    const legs = sdkLegs(newClient);
    const outcomes = await Promise.all([
      legs.stream(TUNNEL, 'token-a', 3000),
      legs.stream(TUNNEL, 'token-a', 3001),
    ]);
    deepStrictEqual(
      [outcomes.map(outcome => outcome.kind), made],
      [['stream', 'stream'], [{tokens: ['token-a'], disposed: false}]],
    );
  });

  it('disposes the client of an older connect token and connects a new one with the new token', async () => {
    const {made, newClient} = factoryOf();
    const legs = sdkLegs(newClient);
    await legs.stream(TUNNEL, 'token-a', 3000);
    await legs.stream(TUNNEL, 'token-b', 3000);
    deepStrictEqual(made, [
      {tokens: ['token-a'], disposed: true},
      {tokens: ['token-b'], disposed: false},
    ]);
  });

  it('holds no client whose connect failed: it is disposed, the stream fails, and the next stream connects afresh', async () => {
    const {made, newClient} = factoryOf([
      Object.assign(new Error('refused'), {statusCode: 401}),
    ]);
    const legs = sdkLegs(newClient);
    const failed = await legs.stream(TUNNEL, 'token-a', 3000);
    const next = await legs.stream(TUNNEL, 'token-a', 3000);
    deepStrictEqual(
      [failed, next.kind, made],
      [
        {kind: 'failed', reason: 'unauthorized', detail: 'refused'},
        'stream',
        [
          {tokens: ['token-a'], disposed: true},
          {tokens: ['token-a'], disposed: false},
        ],
      ],
    );
  });

  it('after a failed connect with a new token, the next stream with the old token connects afresh, never the disposed client', async () => {
    const {made, newClient} = factoryOf([undefined, new Error('gone')]);
    const legs = sdkLegs(newClient);
    await legs.stream(TUNNEL, 'token-a', 3000);
    const failed = await legs.stream(TUNNEL, 'token-b', 3000);
    const back = await legs.stream(TUNNEL, 'token-a', 3000);
    deepStrictEqual(
      [failed.kind, back.kind, made],
      [
        'failed',
        'stream',
        [
          {tokens: ['token-a'], disposed: true},
          {tokens: ['token-b'], disposed: true},
          {tokens: ['token-a'], disposed: false},
        ],
      ],
    );
  });

  it('connects a new token after an older connect it waited on failed, and streams', async () => {
    const {made, newClient} = factoryOf([new Error('gone')]);
    const legs = sdkLegs(newClient);
    const [older, newer] = await Promise.all([
      legs.stream(TUNNEL, 'token-a', 3000),
      legs.stream(TUNNEL, 'token-b', 3000),
    ]);
    deepStrictEqual(
      [older.kind, newer.kind, made],
      [
        'failed',
        'stream',
        [
          {tokens: ['token-a'], disposed: true},
          {tokens: ['token-b'], disposed: false},
        ],
      ],
    );
  });

  it('keeps the newer token’s connect when an older one it replaced fails, so a later stream with the newer token makes no second client', async () => {
    const {made, newClient} = factoryOf([new Error('gone')]);
    const legs = sdkLegs(newClient);
    await Promise.all([
      legs.stream(TUNNEL, 'token-a', 3000),
      legs.stream(TUNNEL, 'token-b', 3000),
    ]);
    const later = await legs.stream(TUNNEL, 'token-b', 3001);
    deepStrictEqual(
      [later.kind, made.filter(each => each.tokens[0] === 'token-b').length],
      ['stream', 1],
    );
  });

  it('gives a failure the reason of its HTTP status, and none when there is no status', async () => {
    const reasons = [];
    for (const failure of [
      Object.assign(new Error('a'), {statusCode: 403}),
      Object.assign(new Error('b'), {statusCode: 429}),
      Object.assign(new Error('c'), {statusCode: 500}),
      new Error('d'),
    ]) {
      const {newClient} = factoryOf([failure]);
      const outcome = await sdkLegs(newClient).stream(TUNNEL, 'token', 1);
      reasons.push(outcome.kind === 'failed' ? outcome.reason : outcome.kind);
    }
    deepStrictEqual(reasons, [
      'unauthorized',
      'limit',
      'refused',
      'unreachable',
    ]);
  });
});
