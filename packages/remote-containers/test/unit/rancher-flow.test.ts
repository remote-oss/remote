import {deepStrictEqual} from 'node:assert';
import {deferred} from '../../src/deferred.ts';
import type {CheckResult} from '../../src/engine/check-and-start.ts';
import type {EngineProvider} from '../../src/engine/providers.ts';
import type {RancherMode, RancherPorts} from '../../src/engine/rancher.ts';
import {rancherFlow} from '../../src/engine/rancher-flow.ts';

const NEVER_ABORTED = new AbortController().signal;
const DOWN =
  'Cannot connect to the Docker daemon at unix:///var/run/docker.sock';

/** The flow for a check that failed with `errorText` while `provider` was in use, with Rancher Desktop as `options` says. */
async function flowOf(
  provider: EngineProvider,
  options: {
    errorText?: string;
    installed?: boolean;
    mode?: RancherMode | undefined;
    answer?: string | undefined;
    results?: CheckResult[];
    flagSet?: boolean;
    /** How long the answer to the offer takes on the clock, in milliseconds. */
    answerMillis?: number;
    /** Receives each wait of the re-checks. */
    waits?: number[];
  } = {},
) {
  const calls: string[] = [];
  const shown: string[] = [];
  const flags = new Map<string, unknown>();
  const results = options.results ?? [{passed: true}];
  let clock = 0;
  const rancher: RancherPorts = {
    schedule: {
      recheckIntervalMilliseconds: 1,
      rechecks: {
        running: {kind: 'count', limit: 2},
        started: {kind: 'count', limit: 2},
      },
    },
    installed: () => {
      calls.push('installed');
      return Promise.resolve(options.installed ?? true);
    },
    mode: () => {
      calls.push('mode');
      return Promise.resolve(
        'mode' in options ? options.mode : ('moby' as const),
      );
    },
    running: () => Promise.resolve(false),
    start: () => {
      calls.push('start');
      return Promise.resolve();
    },
    wait: milliseconds => {
      options.waits?.push(milliseconds);
      return Promise.resolve();
    },
    now: () => clock,
  };
  const outcome = await rancherFlow(
    {
      rancher,
      offer: {
        global: {
          get: key => (options.flagSet === true ? true : flags.get(key)),
          update: (key, value) => {
            flags.set(key, value);
            return Promise.resolve();
          },
        },
        show: message => {
          shown.push(message);
          clock += options.answerMillis ?? 0;
          return Promise.resolve(options.answer);
        },
        openDocumentation: () => {
          calls.push('documentation');
          return Promise.resolve(true);
        },
        translate: template => template,
      },
    },
    provider,
    options.errorText ?? DOWN,
    () => {
      calls.push('check');
      return Promise.resolve(
        results.shift() ?? {passed: false, errorText: DOWN},
      );
    },
    NEVER_ABORTED,
  );
  return {outcome, calls, shown: shown.map(message => message.slice(0, 24))};
}

describe('what follows a failed first check for Rancher Desktop (card #5624, F-0202 6.4 steps 3 and 4)', () => {
  it('F-0202 AC-66: with no provider in use and Rancher Desktop installed in dockerd mode, "Start Rancher Desktop" starts it and the check that follows passes', async () => {
    deepStrictEqual(await flowOf('none', {answer: 'Start Rancher Desktop'}), {
      outcome: 'started',
      calls: ['installed', 'mode', 'start', 'check'],
      shown: ["Docker isn't running, an"],
    });
  });

  it('F-0202 AC-66, AC-47: after an accepted offer, the first re-check waits the whole interval, however long the answer took', async () => {
    const waits: number[] = [];
    await flowOf('none', {
      answer: 'Start Rancher Desktop',
      answerMillis: 5000,
      waits,
    });
    deepStrictEqual(waits, [1]);
  });

  it('F-0202 AC-66: a start whose re-checks all fail is declined with the last failure left to the dialog', async () => {
    deepStrictEqual(
      await flowOf('none', {
        answer: 'Start Rancher Desktop',
        results: [
          {passed: false, errorText: DOWN},
          {passed: false, errorText: DOWN},
        ],
      }),
      {
        outcome: 'declined',
        calls: ['installed', 'mode', 'start', 'check', 'check'],
        shown: ["Docker isn't running, an"],
      },
    );
  });

  it('F-0202 AC-66: "Not Now", a dismissal and a flag already set start nothing', async () => {
    const seen: unknown[] = [];
    for (const options of [
      {answer: 'Not Now'},
      {answer: undefined},
      {answer: 'Start Rancher Desktop', flagSet: true},
    ]) {
      const {outcome, calls} = await flowOf('none', options);
      seen.push([outcome, calls]);
    }
    deepStrictEqual(seen, [
      ['declined', ['installed', 'mode']],
      ['declined', ['installed', 'mode']],
      ['declined', ['installed', 'mode']],
    ]);
  });

  it('F-0202 AC-67: with no provider in use and Rancher Desktop in containerd mode, the message names the mode, "Learn More" opens the documentation and nothing is started', async () => {
    deepStrictEqual(
      await flowOf('none', {mode: 'containerd', answer: 'Learn More'}),
      {
        outcome: 'declined',
        calls: ['installed', 'mode', 'documentation'],
        shown: ['Rancher Desktop is set t'],
      },
    );
  });

  it('F-0202 AC-67, step 3: with Rancher Desktop in use in containerd mode the same message shows, and in dockerd mode, where its start was tried, none does', async () => {
    const containerd = await flowOf('rancher', {
      mode: 'containerd',
      answer: 'Not Now',
    });
    const moby = await flowOf('rancher', {
      mode: 'moby',
      answer: 'Start Rancher Desktop',
    });
    deepStrictEqual(
      [containerd, moby],
      [
        {
          outcome: 'declined',
          calls: ['mode'],
          shown: ['Rancher Desktop is set t'],
        },
        {outcome: 'declined', calls: ['mode'], shown: []},
      ],
    );
  });

  it('F-0202 AC-66, AC-67: a mode that is not known, Rancher Desktop that is not installed, another provider in use and an error that is not the daemon being down offer and start nothing', async () => {
    const seen: unknown[] = [];
    for (const [provider, options] of [
      ['none', {mode: undefined}],
      ['rancher', {mode: undefined}],
      ['none', {installed: false}],
      ['podman', {}],
      ['dockerDesktop', {}],
      ['dockerDesktopLinux', {}],
      ['none', {errorText: 'permission denied'}],
    ] as const) {
      const {outcome, calls, shown} = await flowOf(provider, {
        answer: 'Start Rancher Desktop',
        ...options,
      });
      seen.push([outcome, calls, shown]);
    }
    deepStrictEqual(seen, [
      ['declined', ['installed', 'mode'], []],
      ['declined', ['mode'], []],
      ['declined', ['installed'], []],
      ['declined', [], []],
      ['declined', [], []],
      ['declined', [], []],
      ['declined', [], []],
    ]);
  });

  it('F-0202 AC-66: checks that fail at once share one message, and each goes on when Rancher Desktop was started', async () => {
    const shown: string[] = [];
    const answer = deferred<string>();
    const rancher: RancherPorts = {
      schedule: {
        recheckIntervalMilliseconds: 1,
        rechecks: {
          running: {kind: 'count', limit: 1},
          started: {kind: 'count', limit: 1},
        },
      },
      installed: () => Promise.resolve(true),
      mode: () => Promise.resolve('moby'),
      running: () => Promise.resolve(false),
      start: () => Promise.resolve(),
      wait: () => Promise.resolve(),
      now: () => 0,
    };
    const ports = {
      rancher,
      offer: {
        global: {
          get: () => undefined,
          update: () => Promise.resolve(),
        },
        show: (message: string) => {
          shown.push(message);
          return answer.promise;
        },
        openDocumentation: () => Promise.resolve(true),
        translate: (template: string) => template,
      },
    };
    const asked = [1, 2].map(() =>
      rancherFlow(
        ports,
        'none',
        DOWN,
        () => Promise.resolve({passed: true}),
        NEVER_ABORTED,
      ),
    );
    answer.resolve('Start Rancher Desktop');
    deepStrictEqual(
      [await Promise.all(asked), shown.length],
      [['started', 'started'], 1],
    );
  });
});
