import {deepStrictEqual} from 'node:assert';
import {
  checkAndStart,
  type CheckAndStartOutcome,
  type CheckAndStartPorts,
  type CheckResult,
} from '../../src/engine/check-and-start.ts';
import type {DesktopData} from '../../src/engine/docker-desktop.ts';
import type {EngineProvider} from '../../src/engine/providers.ts';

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
}

/** Ports over a script of check results; `calls` records what happened, and the clock moves by each wait. */
function portsOf(setup: Setup) {
  const calls: string[] = [];
  const controller = new AbortController();
  let clock = 0;
  const ports: CheckAndStartPorts = {
    check: () => {
      calls.push('check');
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
  };
  return {ports, calls, signal: controller.signal};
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

  for (const [reason, installed, errorText] of [
    ['an application that is not installed', false, DOWN],
    ['an error that is not the daemon being down', true, 'denied'],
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
        [{kind: 'failed', errorText}, ['check']],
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
        [{kind: 'failed', errorText: DOWN}, ['check']],
      );
    });
  }

  it('F-0202 AC-44, BR-13: an application already running is not started again and uses the running bound', async () => {
    const {ports, calls, signal} = portsOf({
      data: dataOf({kind: 'count', limit: 1}, {kind: 'count', limit: 5}),
      running: true,
      results: [
        {passed: false, errorText: DOWN},
        {passed: false, errorText: 'still down'},
      ],
    });
    const outcome = await checkAndStart(ports, signal);
    deepStrictEqual(
      [outcome, calls],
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
});
