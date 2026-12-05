import {deepStrictEqual} from 'node:assert';
import {
  downloadPortOf,
  type RelayOutcome,
  type RelayRequest,
} from '../../src/index.ts';

const ADDRESS = 'https://downloads.example.com/server.tar.gz';

/** A request for the archive at `ADDRESS`, with `parts` changed. */
function relayRequest(parts: Partial<RelayRequest> = {}): RelayRequest {
  return {
    address: ADDRESS,
    cancellation: new AbortController().signal,
    redirect: {kind: 'hosts', hosts: ['downloads.example.com']},
    authorizationFor: () => undefined,
    onPercent: () => undefined,
    deadlineMilliseconds: 10_000,
    stallMilliseconds: 5_000,
    maximumBytes: 1_000_000,
    ...parts,
  };
}

/** What a relay gave its sink, in order, and how it ended. */
interface Relayed {
  sink: unknown[];
  outcome: RelayOutcome;
}

/** Relays with an `HttpGet` that answers every request with `answer`. */
async function relayed(
  answer: (address: string) => Response | Promise<Response>,
  parts: Partial<RelayRequest> = {},
): Promise<Relayed> {
  const sink: unknown[] = [];
  async function httpGet(address: string): Promise<Response> {
    return answer(address);
  }
  const outcome = await downloadPortOf(httpGet).relay(relayRequest(parts), {
    start: (status, headers) => {
      sink.push(['start', status, headers]);
    },
    write: segment => {
      sink.push(['write', Buffer.from(segment).toString('utf8')]);
    },
  });
  return {sink, outcome};
}

/** A body that sends `text` and then stays open without sending more. */
function silentAfter(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start: controller => {
      controller.enqueue(new TextEncoder().encode(text));
    },
  });
}

/** A body that sends `text` and then fails. */
function failingAfter(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull: controller => {
      controller.enqueue(new TextEncoder().encode(text));
      controller.error(new Error('connection reset'));
    },
  });
}

describe('the relay of a delegated server download (card #4086)', () => {
  it('relays the status, the announced length and the body, and reports the percentage', async () => {
    const percents: number[] = [];
    const result = await relayed(
      () => new Response('hello', {headers: {'content-length': '5'}}),
      {onPercent: percent => percents.push(percent)},
    );
    deepStrictEqual(
      {...result, percents},
      {
        sink: [
          ['start', 200, [['content-length', '5']]],
          ['write', 'hello'],
        ],
        outcome: {kind: 'relayed'},
        percents: [100],
      },
    );
  });

  it('relays no headers for a body that announces no length', async () => {
    const result = await relayed(() => new Response('hello'));
    deepStrictEqual(result.sink[0], ['start', 200, []]);
  });

  it('follows a redirect to an allowed host and relays the final body', async () => {
    const result = await relayed(address =>
      address === ADDRESS
        ? new Response(null, {
            status: 302,
            headers: {location: 'https://downloads.example.com/final.tar.gz'},
          })
        : new Response('final'),
    );
    deepStrictEqual(result, {
      sink: [
        ['start', 200, []],
        ['write', 'final'],
      ],
      outcome: {kind: 'relayed'},
    });
  });

  it('answers a redirect to a host the rule does not allow with 403 and no body', async () => {
    const result = await relayed(
      () =>
        new Response(null, {
          status: 302,
          headers: {location: 'https://intranet.example.org/'},
        }),
    );
    deepStrictEqual(result, {
      sink: [['start', 403, []]],
      outcome: {
        kind: 'refused',
        status: 403,
        detail: 'redirected to intranet.example.org',
      },
    });
  });

  it('passes on a failing status with no body', async () => {
    const result = await relayed(() => new Response('missing', {status: 404}));
    deepStrictEqual(result, {
      sink: [['start', 404, []]],
      outcome: {kind: 'refused', status: 404, detail: 'HTTP 404'},
    });
  });

  it('answers a success without a body with 502', async () => {
    const result = await relayed(() => new Response(null, {status: 200}));
    deepStrictEqual(result, {
      sink: [['start', 502, []]],
      outcome: {kind: 'refused', status: 502, detail: 'HTTP 200'},
    });
  });

  it('answers a request that fails with 502', async () => {
    const result = await relayed(() => {
      throw new Error('getaddrinfo ENOTFOUND downloads.example.com');
    });
    deepStrictEqual(result, {
      sink: [['start', 502, []]],
      outcome: {
        kind: 'refused',
        status: 502,
        detail: 'getaddrinfo ENOTFOUND downloads.example.com',
      },
    });
  });

  it('answers a request that fails with something other than an error with 502', async () => {
    const result = await relayed(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- the row is about a thrown non-error
      throw 'refused';
    });
    deepStrictEqual(result.outcome, {
      kind: 'refused',
      status: 502,
      detail: 'refused',
    });
  });

  it('ends a body that stays silent as stalled, after the bytes it relayed', async () => {
    const result = await relayed(() => new Response(silentAfter('he')), {
      stallMilliseconds: 20,
    });
    deepStrictEqual(result, {
      sink: [
        ['start', 200, []],
        ['write', 'he'],
      ],
      outcome: {kind: 'cut', ending: 'stalled'},
    });
  });

  it('ends a body longer than it announced as too large', async () => {
    const result = await relayed(
      () => new Response('hello', {headers: {'content-length': '2'}}),
    );
    deepStrictEqual(result.outcome, {kind: 'cut', ending: 'tooLarge'});
  });

  it('a body that fails after its start ends refused without a second start', async () => {
    const result = await relayed(() => new Response(failingAfter('he')));
    deepStrictEqual(
      [result.sink[0], result.sink.length <= 2, result.outcome],
      [
        ['start', 200, []],
        true,
        {kind: 'refused', status: 502, detail: 'connection reset'},
      ],
    );
  });
});
