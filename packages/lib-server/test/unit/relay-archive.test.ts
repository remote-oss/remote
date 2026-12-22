import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {RedirectRule} from 'lib-product';
import {
  type ArchiveRelay,
  relayArchive,
  type RelayOutcome,
  type RelayRequest,
  type RelaySink,
} from '../../src/index.ts';

const ADDRESS = 'https://files.example.invalid/cli/server.tar.gz';

const SOURCE_ONLY: RedirectRule = {
  kind: 'hosts',
  hosts: ['files.example.invalid'],
};

const BOUNDS = {
  deadlineMilliseconds: 30_000,
  stallMilliseconds: 5000,
  maximumBytes: 1_000_000,
};

const NETRC = 'machine files.example.invalid login alice password s3cret-pw';

const SINK: RelaySink = {start: () => undefined, write: () => undefined};

interface RelayRun {
  outcome: RelayOutcome;
  requests: RelayRequest[];
  sinks: RelaySink[];
  percents: number[];
}

/** Relays `relay`, filled with defaults, through a port whose relay `settle` answers. */
async function runRelay(
  relay: Partial<ArchiveRelay>,
  settle: (request: RelayRequest) => Promise<RelayOutcome> = () =>
    Promise.resolve({kind: 'relayed'}),
): Promise<RelayRun> {
  const requests: RelayRequest[] = [];
  const sinks: RelaySink[] = [];
  const percents: number[] = [];
  const outcome = await relayArchive(
    {
      address: ADDRESS,
      redirect: SOURCE_ONLY,
      downloadBounds: BOUNDS,
      cancellation: new AbortController().signal,
      ...relay,
    },
    {
      download: {
        download: () => Promise.reject(new Error('not downloaded')),
        relay: (request, sink) => {
          requests.push(request);
          sinks.push(sink);
          return settle(request);
        },
      },
      credentials: {readNetrc: () => Promise.resolve(NETRC)},
      logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
    },
    SINK,
    percent => {
      percents.push(percent);
    },
  );
  return {outcome, requests, sinks, percents};
}

/** Settles once the request's signal aborts. */
function aborted(request: RelayRequest): Promise<RelayOutcome> {
  return new Promise(resolve => {
    request.cancellation.addEventListener('abort', () => {
      resolve({kind: 'cut', ending: 'stalled'});
    });
  });
}

describe('an archive relayed to the editor (card #4086)', () => {
  it('relays the address with its rule, its bounds and the netrc authorization, to the sink given', async () => {
    const {requests, sinks} = await runRelay({});
    deepStrictEqual(
      [
        requests.map(request => [
          request.address,
          request.redirect,
          request.deadlineMilliseconds,
          request.stallMilliseconds,
          request.maximumBytes,
          request.authorizationFor(ADDRESS),
          request.authorizationFor('https://other.example.invalid/a'),
        ]),
        sinks,
      ],
      [
        [
          [
            ADDRESS,
            SOURCE_ONLY,
            BOUNDS.deadlineMilliseconds,
            BOUNDS.stallMilliseconds,
            BOUNDS.maximumBytes,
            `Basic ${Buffer.from('alice:s3cret-pw').toString('base64')}`,
            undefined,
          ],
        ],
        [SINK],
      ],
    );
  });

  it("gives the editor's percent callback to the port", async () => {
    const {percents} = await runRelay({}, request => {
      request.onPercent(40);
      request.onPercent(100);
      return Promise.resolve({kind: 'relayed'});
    });
    deepStrictEqual(percents, [40, 100]);
  });

  it("returns the port's outcome", async () => {
    const refused: RelayOutcome = {
      kind: 'refused',
      status: 403,
      detail: 'forbidden',
    };
    const {outcome} = await runRelay({}, () => Promise.resolve(refused));
    deepStrictEqual(outcome, refused);
  });

  it('stops the relay at the deadline of its bounds', async () => {
    const {outcome, requests} = await runRelay(
      {downloadBounds: {...BOUNDS, deadlineMilliseconds: 20}},
      aborted,
    );
    deepStrictEqual(
      [
        outcome,
        requests.map(
          request => (request.cancellation.reason as DOMException).name,
        ),
      ],
      [{kind: 'cut', ending: 'stalled'}, ['TimeoutError']],
    );
  });

  it("stops the relay when the editor's cancellation fires", async () => {
    const controller = new AbortController();
    const {requests} = await runRelay(
      {cancellation: controller.signal},
      request => {
        const stopped = aborted(request);
        controller.abort(new Error('closed'));
        return stopped;
      },
    );
    deepStrictEqual(
      requests.map(request => (request.cancellation.reason as Error).message),
      ['closed'],
    );
  });
});
