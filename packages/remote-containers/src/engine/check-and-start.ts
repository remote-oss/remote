/**
 * @fileoverview C2's check-and-start step: the check runs; when it fails because the daemon is not up and the provider
 * in use is one the host can start, Docker Desktop or Rancher Desktop (in its dockerd mode), it is started (unless
 * it already runs) and the check is repeated on a bounded schedule, each repeat beginning one interval after the
 * check before it began. A provider's processes are never stopped. Only
 * the provider in use is started. Cancelling ends the repeats at once.
 */

import {
  type DesktopData,
  daemonDownText,
  mayRecheck,
  recheckBoundOf,
  shouldStartDesktop,
} from './docker-desktop.ts';
import type {EngineProvider} from './providers.ts';
import type {PodmanPorts} from './podman-machine.ts';
import type {RancherPorts} from './rancher.ts';
import type {Starter, Timing} from './start-ports.ts';

/** What one run of the check came to. */
export type CheckResult = {passed: true} | {passed: false; errorText: string};

/** What the step needs of its host to start Docker Desktop and wait for it. */
export interface DesktopPorts extends Timing {
  /** The host's start data; none for a host that cannot start Docker Desktop. */
  data: DesktopData | undefined;
  /** Whether Docker Desktop is installed at its standard location. */
  installed(): Promise<boolean>;
  /** Whether its process is listed now. */
  running(): Promise<boolean>;
  /** Starts it detached and in the background; a program that cannot be started is no failure of the step. */
  start(): Promise<void>;
}

/** What the step needs of its surroundings. */
export interface CheckAndStartPorts extends DesktopPorts {
  /** Runs the check once. */
  check(cancellation: AbortSignal): Promise<CheckResult>;
  /** The provider in use, decided when a check has failed and before anything is started. */
  provider(cancellation: AbortSignal): Promise<EngineProvider>;
  /** Rancher Desktop, on a host that has it. */
  rancher?: RancherPorts;
  /** The Podman machine of the program the check ran, on a host whose Podman has one. */
  podman?: PodmanPorts;
}

/** How the step ended: the check passed, its last failure stands with the provider in use when it was read, or the step was cancelled. */
export type CheckAndStartOutcome =
  | {kind: 'ok'}
  | {kind: 'failed'; errorText: string; provider?: EngineProvider}
  | {kind: 'stopped'};

/** Whether the signal has ended; read through a call because it changes while the step waits. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * Starts `starter`'s provider unless it runs, and repeats `check` on its schedule until it passes, the bound ends or
 * `cancellation` does. A repeat begins one interval after the check before it began, which began at `firstCheckBegan`.
 */
async function startAndRecheck(
  starter: Starter,
  check: CheckAndStartPorts['check'],
  firstErrorText: string,
  cancellation: AbortSignal,
  firstCheckBegan: number,
): Promise<CheckAndStartOutcome> {
  const running = await starter.running();
  const began = starter.now();
  if (!running) {
    await starter.start();
  }
  const bound = recheckBoundOf(starter.schedule, !running);
  let last = firstErrorText;
  let checkBegan = firstCheckBegan;
  for (
    let done = 0;
    mayRecheck(bound, done, starter.now() - began);
    done += 1
  ) {
    await starter.wait(
      Math.max(
        0,
        starter.schedule.recheckIntervalMilliseconds -
          (starter.now() - checkBegan),
      ),
      cancellation,
    );
    if (isAborted(cancellation)) {
      return {kind: 'stopped'};
    }
    checkBegan = starter.now();
    const again = await check(cancellation);
    if (again.passed) {
      return {kind: 'ok'};
    }
    last = again.errorText;
  }
  return {kind: 'failed', errorText: last};
}

/**
 * Starts Rancher Desktop and repeats the check, as the step does for the provider in use, the way an accepted offer
 * does too: the same notification, bounds and cancellation.
 */
export function startRancher(
  rancher: RancherPorts,
  check: CheckAndStartPorts['check'],
  firstErrorText: string,
  cancellation: AbortSignal,
  firstCheckBegan: number,
): Promise<CheckAndStartOutcome> {
  return startAndRecheck(
    rancher,
    check,
    firstErrorText,
    cancellation,
    firstCheckBegan,
  );
}

/** Runs the check, and when it fails for the reason the provider in use answers, starts it and repeats the check. */
export async function checkAndStart(
  ports: CheckAndStartPorts,
  cancellation: AbortSignal,
): Promise<CheckAndStartOutcome> {
  const firstBegan = ports.now();
  const first = await ports.check(cancellation);
  if (first.passed) {
    return {kind: 'ok'};
  }
  const {data, rancher, podman} = ports;
  if (data === undefined) {
    return {kind: 'failed', errorText: first.errorText};
  }
  const provider = await ports.provider(cancellation);
  if (
    provider === 'rancher' &&
    rancher !== undefined &&
    daemonDownText(first.errorText) &&
    (await rancher.mode(cancellation)) === 'moby'
  ) {
    return startRancher(
      rancher,
      signal => ports.check(signal),
      first.errorText,
      cancellation,
      firstBegan,
    );
  }
  if (
    provider === 'podman' &&
    podman !== undefined &&
    (await podman.stopped(cancellation))
  ) {
    return startAndRecheck(
      podman,
      signal => ports.check(signal),
      first.errorText,
      cancellation,
      firstBegan,
    );
  }
  if (!shouldStartDesktop(data, provider, first.errorText)) {
    return {kind: 'failed', errorText: first.errorText, provider};
  }
  return startAndRecheck(
    {...ports, schedule: data},
    signal => ports.check(signal),
    first.errorText,
    cancellation,
    firstBegan,
  );
}
