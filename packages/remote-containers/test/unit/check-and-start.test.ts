import {deepStrictEqual} from 'node:assert';
import {
  checkAndStart,
  type CheckAndStartOutcome,
  type CheckAndStartPorts,
  type CheckResult,
} from '../../src/engine/check-and-start.ts';
import type {DesktopData} from '../../src/engine/docker-desktop.ts';
import type {EngineProvider} from '../../src/engine/providers.ts';
import type {PodmanMachineState} from '../../src/engine/podman-machine.ts';
import type {RancherMode} from '../../src/engine/rancher.ts';

const DOWN = 'failed to connect to the docker API at npipe';

/** Start data with a 10 ms interval and the given bounds. */
function dataOf(
  running: DesktopData['rechecks']['running'],
  started: DesktopData['rechecks']['started'],
): DesktopData {
  return {
    installation: {kind: 'file', path: '/Applications/Docker.app'},
    start: {program: 'open', parameters: ['-g', '-a', 'Docker']},
    listing: {
      program: 'pgrep',
      parameters: ['-x', 'Docker'],
      processName: 'Docker',
    },
    recheckIntervalMilliseconds: 10,
    rechecks: {running, started},
  };
}

interface Setup {
  results: CheckResult[];
  data?: DesktopData;
  installed?: boolean;
  provider?: EngineProvider;
  running?: boolean;
  abortOnWait?: boolean;
  /** How long each check takes, in milliseconds on the clock. */
  checkMillis?: number;
  /** Rancher Desktop's ports: the mode it is in, and whether it runs. */
  rancher?: {mode: RancherMode | undefined; running?: boolean};
  /** The Podman machine's ports: its state. */
  podman?: {state: PodmanMachineState | undefined};
}

/** Ports over a script of check results; `calls` records what happened, and the clock moves by each wait. */
function portsOf(setup: Setup) {
  const calls: string[] = [];
  const checkStarts: number[] = [];
  const controller = new AbortController();
  let clock = 0;
  const ports: CheckAndStartPorts = {
    check: () => {
      calls.push('check');
      checkStarts.push(clock);
      clock += setup.checkMillis ?? 0;
      return Promise.resolve(setup.results.shift() ?? {passed: true});
    },
    data: setup.data,
    installed: () => Promise.resolve(setup.installed ?? true),
    provider: () =>
      Promise.resolve(
        setup.provider ??
          (setup.installed === false ? 'none' : 'dockerDesktop'),
      ),
    running: () => Promise.resolve(setup.running ?? false),
    start: () => {
      calls.push('start');
      return Promise.resolve();
    },
    wait: milliseconds => {
      calls.push('wait');
      clock += milliseconds;
      if (setup.abortOnWait === true) {
        controller.abort();
      }
      return Promise.resolve();
    },
    now: () => clock,
    ...(setup.podman === undefined
      ? {}
      : {
          podman: {
            schedule: {
              recheckIntervalMilliseconds: 10,
              rechecks: {
                running: {kind: 'count' as const, limit: 1},
                started: {kind: 'count' as const, limit: 2},
              },
            },
            stopped: () => {
              calls.push('podman stopped');
              return Promise.resolve(setup.podman?.state === 'stopped');
            },
            running: () => Promise.resolve(setup.podman?.state === 'running'),
            start: () => {
              calls.push('podman start');
              return Promise.resolve();
            },
            wait: (milliseconds: number) => {
              calls.push('wait');
              clock += milliseconds;
              if (setup.abortOnWait === true) {
                controller.abort();
              }
              return Promise.resolve();
            },
            now: () => clock,
          },
        }),
    ...(setup.rancher === undefined
      ? {}
      : {
          rancher: {
            schedule: {
              recheckIntervalMilliseconds: 10,
              rechecks: {
                running: {kind: 'count' as const, limit: 1},
                started: {kind: 'count' as const, limit: 2},
              },
            },
            installed: () => Promise.resolve(true),
            mode: () => {
              calls.push('mode');
              return Promise.resolve(setup.rancher?.mode);
            },
            running: () => Promise.resolve(setup.rancher?.running ?? false),
            start: () => {
              calls.push('rancher start');
              return Promise.resolve();
            },
            wait: (milliseconds: number) => {
              calls.push('wait');
              clock += milliseconds;
              return Promise.resolve();
            },
            now: () => clock,
          },
        }),
  };
  return {ports, calls, checkStarts, signal: controller.signal};
}

/** What the step ends with and the calls it makes over `setup`. */
async function stepRan(
  setup: Setup,
): Promise<[CheckAndStartOutcome, string[]]> {
  const {ports, calls, signal} = portsOf(setup);
  return [await checkAndStart(ports, signal), calls];
}

/** What the step ends with and the calls it makes when the first check fails with `errorText` and `setup` leaves nothing to start. */
function keptFailure(
  setup: Omit<Setup, 'results'>,
  errorText: string,
): Promise<[CheckAndStartOutcome, string[]]> {
  return stepRan({...setup, results: [{passed: false, errorText}]});
}

/** Docker Desktop for Linux's table: six re-checks for a running service, five minutes for one this check started. */
const LINUX_DATA = dataOf(
  {kind: 'count', limit: 6},
  {kind: 'time', limit: 300_000},
);

/** A script of checks that fail twice, the second time with another text. */
function stillDown(): Setup['results'] {
  return [
    {passed: false, errorText: DOWN},
    {passed: false, errorText: 'still down'},
  ];
}

describe('check and start (card containers-200, §2)', () => {
  it('F-0202 AC-24, BR-13: a passing check ends the step at once', async () => {
    const {ports, calls, signal} = portsOf({results: [{passed: true}]});
    const outcome = await checkAndStart(ports, signal);
    deepStrictEqual([outcome, calls], [{kind: 'ok'}, ['check']]);
  });

  it('F-0202 AC-57, BR-12: a host without start data keeps the first failure', async () => {
    deepStrictEqual(await keptFailure({}, DOWN), [
      {kind: 'failed', errorText: DOWN},
      ['check'],
    ]);
  });

  for (const [reason, installed, errorText, provider] of [
    ['an application that is not installed', false, DOWN, 'none'],
    [
      'an error that is not the daemon being down',
      true,
      'denied',
      'dockerDesktop',
    ],
  ] as const) {
    it(`F-0202 AC-57, BR-12: ${reason} keeps the failure`, async () => {
      deepStrictEqual(
        await keptFailure(
          {
            data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 2}),
            installed,
          },
          errorText,
        ),
        [{kind: 'failed', errorText, provider}, ['check']],
      );
    });
  }

  for (const [title, data, provider] of [
    [
      'F-0202 AC-24, BR-13: a daemon that is down starts the application and the repeated check passes',
      dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
      'dockerDesktop',
    ],
    [
      'F-0202 AC-70 (c5623-linux-service): with Docker Desktop for Linux in use and its service not active, a daemon that is down starts the service, and the open goes on once the daemon answers',
      LINUX_DATA,
      'dockerDesktopLinux',
    ],
  ] as const) {
    it(title, async () => {
      deepStrictEqual(
        await stepRan({
          data,
          provider,
          results: [
            {passed: false, errorText: DOWN},
            {passed: false, errorText: DOWN},
            {passed: true},
          ],
        }),
        [{kind: 'ok'}, ['check', 'start', 'wait', 'check', 'wait', 'check']],
      );
    });
  }

  it('F-0202 AC-70 (c5623-linux-service): a service that is already active is not started again, and six re-checks that fail end the step with the last failure', async () => {
    const [outcome, calls] = await stepRan({
      data: LINUX_DATA,
      provider: 'dockerDesktopLinux',
      running: true,
      results: Array.from({length: 7}, () => ({
        passed: false as const,
        errorText: DOWN,
      })),
    });
    deepStrictEqual(
      [outcome, calls.filter(call => call !== 'wait' && call !== 'check')],
      [{kind: 'failed', errorText: DOWN}, []],
    );
  });

  it('F-0202 AC-70 (c5623-linux-service): the Cancel of the notification ends the wait at once and the step is stopped', async () => {
    deepStrictEqual(
      await stepRan({
        data: LINUX_DATA,
        provider: 'dockerDesktopLinux',
        abortOnWait: true,
        results: [{passed: false, errorText: DOWN}],
      }),
      [{kind: 'stopped'}, ['check', 'start', 'wait']],
    );
  });

  for (const provider of ['podman', 'rancher', 'none'] as const) {
    it(`F-0202 AC-64 (c5622-podman-in-use), BR-14: with ${provider} in use, a daemon that is down starts nothing, though Docker Desktop is installed`, async () => {
      deepStrictEqual(
        await keptFailure(
          {
            data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
            installed: true,
            provider,
          },
          DOWN,
        ),
        [{kind: 'failed', errorText: DOWN, provider}, ['check']],
      );
    });
  }

  it('F-0202 AC-44, BR-13: an application already running is not started again and uses the running bound', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 5}),
        running: true,
        results: stillDown(),
      }),
      [{kind: 'failed', errorText: 'still down'}, ['check', 'wait', 'check']],
    );
  });

  it('F-0202 AC-56: a timed bound ends the repeats once the time since the start is over', async () => {
    const {ports, calls, signal} = portsOf({
      data: dataOf({kind: 'count', limit: 1}, {kind: 'time', limit: 25}),
      results: Array.from({length: 10}, () => ({
        passed: false as const,
        errorText: DOWN,
      })),
    });
    const outcome = await checkAndStart(ports, signal);
    deepStrictEqual(
      [outcome, calls.filter(call => call === 'wait').length],
      [{kind: 'failed', errorText: DOWN}, 3],
    );
  });

  it('F-0202 AC-32: cancelling during a wait ends the step without another check', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 3}, {kind: 'count', limit: 3}),
        abortOnWait: true,
        results: [{passed: false, errorText: DOWN}],
      }),
      [{kind: 'stopped'}, ['check', 'start', 'wait']],
    );
  });

  it('F-0202 AC-65: with Rancher Desktop in use, in its dockerd mode, and the daemon down, it is started without a question and the repeated check passes, and Docker Desktop is not started', async () => {
    const {ports, calls, signal} = portsOf({
      data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
      installed: true,
      provider: 'rancher',
      rancher: {mode: 'moby'},
      results: [
        {passed: false, errorText: DOWN},
        {passed: false, errorText: DOWN},
        {passed: true},
      ],
    });
    const outcome = await checkAndStart(ports, signal);
    deepStrictEqual(
      [outcome, calls],
      [
        {kind: 'ok'},
        ['check', 'mode', 'rancher start', 'wait', 'check', 'wait', 'check'],
      ],
    );
  });

  it('F-0202 AC-65: a Rancher Desktop that already runs is not started again and its re-checks run out with the last failure', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
        provider: 'rancher',
        rancher: {mode: 'moby', running: true},
        results: stillDown(),
      }),
      [
        {kind: 'failed', errorText: 'still down'},
        ['check', 'mode', 'wait', 'check'],
      ],
    );
  });

  it('F-0202 AC-67: with Rancher Desktop in use in containerd mode, or in a mode that is not known, or with an error that is not the daemon being down, nothing is started and the failure and the provider are told', async () => {
    const seen: unknown[] = [];
    for (const [mode, errorText] of [
      ['containerd', DOWN],
      [undefined, DOWN],
      ['moby', 'denied'],
    ] as const) {
      const {ports, calls, signal} = portsOf({
        data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
        provider: 'rancher',
        rancher: {mode},
        results: [{passed: false, errorText}],
      });
      seen.push([await checkAndStart(ports, signal), calls]);
    }
    deepStrictEqual(seen, [
      [
        {kind: 'failed', errorText: DOWN, provider: 'rancher'},
        ['check', 'mode'],
      ],
      [
        {kind: 'failed', errorText: DOWN, provider: 'rancher'},
        ['check', 'mode'],
      ],
      [{kind: 'failed', errorText: 'denied', provider: 'rancher'}, ['check']],
    ]);
  });

  it('F-0202 AC-64, AC-65: with another provider in use, Rancher Desktop is not started whatever its mode', async () => {
    const {ports, calls, signal} = portsOf({
      data: dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
      installed: false,
      provider: 'podman',
      rancher: {mode: 'moby'},
      results: [{passed: false, errorText: DOWN}],
    });
    deepStrictEqual(
      [await checkAndStart(ports, signal), calls],
      [{kind: 'failed', errorText: DOWN, provider: 'podman'}, ['check']],
    );
  });

  it('F-0202 AC-72: with Podman in use and its machine stopped, the machine is started without a question and the re-checks end the step when Podman answers', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 5}),
        provider: 'podman',
        podman: {state: 'stopped'},
        results: [
          {passed: false, errorText: 'Cannot connect to Podman'},
          {passed: false, errorText: 'Cannot connect to Podman'},
        ],
      }),
      [
        {kind: 'ok'},
        [
          'check',
          'podman stopped',
          'podman start',
          'wait',
          'check',
          'wait',
          'check',
        ],
      ],
    );
  });

  it('F-0202 AC-72: the Cancel of the notification ends the wait for the Podman machine at once and the step is stopped', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 5}),
        provider: 'podman',
        podman: {state: 'stopped'},
        abortOnWait: true,
        results: [{passed: false, errorText: 'Cannot connect to Podman'}],
      }),
      [{kind: 'stopped'}, ['check', 'podman stopped', 'podman start', 'wait']],
    );
  });

  it('F-0202 AC-72: re-checks that run out end the step with the last failure, and the machine is not started again', async () => {
    deepStrictEqual(
      await stepRan({
        data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 2}),
        provider: 'podman',
        podman: {state: 'stopped'},
        results: [
          {passed: false, errorText: 'Cannot connect to Podman'},
          {passed: false, errorText: 'one'},
          {passed: false, errorText: 'two'},
        ],
      }),
      [
        {kind: 'failed', errorText: 'two'},
        [
          'check',
          'podman stopped',
          'podman start',
          'wait',
          'check',
          'wait',
          'check',
        ],
      ],
    );
  });

  it('F-0202 AC-72: a machine that runs, a machine that does not exist and a host with no machine start nothing, and the failure and the provider are told', async () => {
    const seen: unknown[] = [];
    for (const podman of [
      {state: 'running' as const},
      {state: undefined},
      undefined,
    ]) {
      seen.push(
        await keptFailure(
          {
            data: LINUX_DATA,
            provider: 'podman',
            ...(podman === undefined ? {} : {podman}),
          },
          'Cannot connect to Podman',
        ),
      );
    }
    const told = {
      kind: 'failed',
      errorText: 'Cannot connect to Podman',
      provider: 'podman',
    };
    deepStrictEqual(seen, [
      [told, ['check', 'podman stopped']],
      [told, ['check', 'podman stopped']],
      [told, ['check']],
    ]);
  });

  it('F-0202 AC-72, BR-14: with Podman in use and its machine stopped, Docker Desktop is not started though it is installed', async () => {
    const [, calls] = await stepRan({
      data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 1}),
      provider: 'podman',
      installed: true,
      podman: {state: 'stopped'},
      results: [{passed: false, errorText: DOWN}],
    });
    deepStrictEqual(calls.includes('start'), false);
  });

  it('F-0202 AC-72: with another provider in use the machine is not read', async () => {
    const [, calls] = await keptFailure(
      {data: LINUX_DATA, provider: 'rancher', podman: {state: 'stopped'}},
      'Cannot connect to Podman',
    );
    deepStrictEqual(calls, ['check']);
  });

  it('F-0202 AC-47: with checks that take 1.3 s, the re-checks still begin every 5 s from the first check’s start, and the six end the step at 31.3 s', async () => {
    const {ports, checkStarts, signal} = portsOf({
      data: {
        ...dataOf({kind: 'count', limit: 6}, {kind: 'count', limit: 6}),
        recheckIntervalMilliseconds: 5000,
      },
      checkMillis: 1300,
      results: Array.from({length: 7}, () => ({
        passed: false as const,
        errorText: DOWN,
      })),
    });
    const outcome = await checkAndStart(ports, signal);
    deepStrictEqual(
      [outcome, checkStarts, ports.now()],
      [
        {kind: 'failed', errorText: DOWN},
        [0, 5000, 10_000, 15_000, 20_000, 25_000, 30_000],
        31_300,
      ],
    );
  });

  /** The start of each check of a provider that is down on every check, each of 3 ms, with `data` as its schedule. */
  async function startsWhileDown(
    data: ReturnType<typeof dataOf>,
    provider: 'rancher' | 'podman',
    providerPorts: {rancher: {mode: 'moby'}} | {podman: {state: 'stopped'}},
  ) {
    const {ports, checkStarts, signal} = portsOf({
      data,
      provider,
      ...providerPorts,
      checkMillis: 3,
      results: Array.from({length: 3}, () => ({
        passed: false as const,
        errorText: DOWN,
      })),
    });
    await checkAndStart(ports, signal);
    return checkStarts;
  }

  it('F-0202 AC-47: Rancher Desktop’s re-checks begin from the first check’s start too', async () => {
    deepStrictEqual(
      await startsWhileDown(
        dataOf({kind: 'count', limit: 2}, {kind: 'count', limit: 3}),
        'rancher',
        {rancher: {mode: 'moby'}},
      ),
      [0, 10, 20],
    );
  });

  it('F-0202 AC-47, AC-72: the Podman machine’s re-checks begin from the first check’s start too', async () => {
    deepStrictEqual(
      await startsWhileDown(
        dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 3}),
        'podman',
        {podman: {state: 'stopped'}},
      ),
      [0, 10, 20],
    );
  });
});
