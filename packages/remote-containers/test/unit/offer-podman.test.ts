import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {OFFER_PODMAN_FLAG, podmanOffer} from '../../src/engine/offer-podman.ts';

/** The offer over a memento, an answer for the message and a write that `fails` or not; what it did is in the returned record. */
async function offeredWith(options: {
  answer?: string;
  flag?: boolean;
  runs?: boolean;
  fails?: boolean;
}) {
  const sink = new MemorySink();
  const flags = new Map<string, unknown>(
    options.flag === true ? [[OFFER_PODMAN_FLAG, true]] : [],
  );
  const asked: string[] = [];
  const outcome = await podmanOffer(
    {
      global: {
        get: key => flags.get(key),
        update: (key, value) => {
          flags.set(key, value);
          return Promise.resolve();
        },
      },
      show: () => {
        asked.push('message');
        return Promise.resolve(options.answer);
      },
      setPodman: () =>
        options.fails === true
          ? Promise.reject(new Error('read only'))
          : Promise.resolve(),
      translate: template => template,
      logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    },
    () => {
      asked.push('probe');
      return Promise.resolve(options.runs ?? true);
    },
  );
  return {
    outcome,
    asked,
    flags: [...flags],
    lines: sink.lines.map(line => `${line.level}: ${line.message}`),
  };
}

describe('the offer of Podman (card #5622, F-0202 6.4 step 4)', () => {
  it('F-0202 AC-68: a flag that is set asks nothing, not even whether Podman starts', async () => {
    deepStrictEqual(await offeredWith({flag: true}), {
      outcome: 'declined',
      asked: [],
      flags: [[OFFER_PODMAN_FLAG, true]],
      lines: [],
    });
  });

  it('F-0202 AC-68: a Podman that does not start is offered nowhere', async () => {
    deepStrictEqual(await offeredWith({runs: false, answer: 'Use Podman'}), {
      outcome: 'declined',
      asked: ['probe'],
      flags: [],
      lines: [],
    });
  });

  it('F-0202 AC-68: a setting that cannot be written is logged and the offer is declined, with nothing remembered', async () => {
    deepStrictEqual(await offeredWith({answer: 'Use Podman', fails: true}), {
      outcome: 'declined',
      asked: ['probe', 'message'],
      flags: [],
      lines: [
        'warn: dev.containers.dockerPath could not be set to podman: Error: read only',
      ],
    });
  });
});
