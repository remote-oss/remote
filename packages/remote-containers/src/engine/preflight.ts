/**
 * @fileoverview The checks of the Docker CLI: the first check before a reload or a picker, which shows its own
 * dialogs; the second check inside the resolve, which shows nothing; and the current context.
 */

import type {Logger} from 'lib-log';
import type {ErrorButton} from '../surfaces/choose.ts';
import {
  BUTTON_LINKS,
  type CheckHost,
  checkHostOf,
  composeDialogOf,
  dashHostDialogOf,
  dialogOf,
  type EngineButton,
  type EngineDialog,
  missingCliPlaceOf,
  type Translate,
} from '../surfaces/engine-dialogs.ts';
import {
  firstCheckOutcomeOf,
  type FirstCheckOutcome,
  type QueryResult,
  type SecondCheckOutcome,
  secondCheckOutcomeOf,
} from './check-outcome.ts';
import {
  type CheckAndStartOutcome,
  type CheckResult,
  checkAndStart,
  type DesktopPorts,
} from './check-and-start.ts';
import {type ComposeRoute, composeRouteOf} from './compose-route.ts';
import {
  DEFAULT_PROGRAM,
  type Executable,
  executableOf,
  type ProgramSearch,
} from './executable.ts';
import {daemonDownText} from './docker-desktop.ts';
import {desktopLinuxOffered} from './offer-docker-desktop-linux.ts';
import {
  PODMAN_PROGRAM,
  podmanOffer,
  type PodmanOfferPorts,
} from './offer-podman.ts';
import type {PodmanPorts} from './podman-machine.ts';
import type {RancherOfferPorts} from './offer-rancher.ts';
import type {RancherPorts} from './rancher.ts';
import {rancherFlow} from './rancher-flow.ts';
import type {OfferPorts} from './provider-offer.ts';
import type {EngineHost} from './engine-host.ts';
import type {BoxCounter} from './pausable-timer.ts';
import {QUERY_TIMEOUT_MILLISECONDS, queryDeadline} from './query-deadline.ts';
import {
  DESKTOP_LINUX_CONTEXT,
  type EngineProvider,
  providerInUse,
} from './providers.ts';
import {
  type DaemonFigures,
  daemonFiguresOf,
  type HostRequirements,
  requirementsOfLabel,
} from './host-requirements.ts';
import {idLabels} from '../lifecycle/labels.ts';
import {dashHostOf, sshHostOf} from './ssh-endpoint.ts';
import type {QuestionOutcome} from './ssh-questions.ts';
import {apiCheckSkipped} from './version-reply.ts';
import {
  remoteEngineErrorShown,
  type RemoteWindowPorts,
} from './remote-engine-error.ts';

/** The log line of a first check whose version reply names no server API version. */
const API_CHECK_SKIPPED =
  "the engine's version reply names no server API version; the API check was skipped";

/** The modal error dialog and the other editor actions the first check needs. */
export interface EngineDialogPort {
  /** Shows a modal error with its detail and buttons; undefined when the user cancelled. */
  showError(
    message: string,
    detail: string,
    items: readonly string[],
  ): Promise<string | undefined>;
  /**
   * Shows a modal dialog with `icon`, its detail and its buttons, a button marked as the close affordance standing for
   * the dialog's own close; the chosen button's title, or undefined when the user cancelled.
   */
  showModal(
    icon: 'error' | 'info',
    message: string,
    detail: string,
    buttons: readonly ErrorButton[],
  ): Promise<string | undefined>;
  openExternal(address: string): Promise<unknown>;
  /** Runs Install Docker in WSL. */
  installInWSL(): Promise<void>;
  revealLog(): void;
}

/** Everything the checks need from their surroundings. */
export interface PreflightDependencies {
  /** The program for a file, made once the setting has named it. */
  engineFor(file: string): EngineHost;
  /** `dev.containers.dockerPath` as the editor reports it now. */
  dockerPath(): unknown;
  /** The platform the Docker program runs on, which reads a relative value that has no folder to resolve against. */
  platform: string;
  /** Where a bare program name is looked up on a Windows client; the editor's own `PATH` when absent. */
  programSearch?: ProgramSearch;
  dialogs: EngineDialogPort;
  translate: Translate;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer(milliseconds: number, callback: () => void): () => void;
  clock(): number;
  logger: Logger;
  /** The PATH of the extension host, for the line that names where a program was looked for. */
  searchPath(): string;
  /** The boxes an SSH endpoint's questions open; a query's timer waits while one is open. */
  boxes?: BoxCounter;
  /** The engine for a program whose questions' outcomes are added to `outcome`, for an operation that shows them. */
  observedEngineFor?(file: string, outcome: QuestionOutcome): EngineHost;
  /** Where the check runs, when the window's remote name doesn't say it: a held engine's host, or `executeInWSL`'s distro. */
  checkHost?: CheckHost;
  /** The log lines on this Windows machine, its build and WSL's status, after a Docker program was not found on it. */
  windowsReport?(cancellation: AbortSignal): Promise<readonly string[]>;
  /**
   * The address the Docker CLI will talk to now (`endpointInEffect`); a check that has none reads every endpoint as
   * local. `started` is called once a Docker run it makes has started.
   */
  endpoint?(
    base: string | undefined,
    cancellation: AbortSignal,
    started?: () => void,
  ): Promise<string | undefined>;
  /** Starts Docker Desktop when the second check finds the daemon down; a host without it has none. */
  desktop?: DesktopPorts;
  /** The `DOCKER_HOST` of the engine environment, which names the provider in use when no program does. */
  dockerHost?(): string | undefined;
  /** What the offer of Podman needs of the editor; a host without it never offers. */
  podmanOffer?: Pick<PodmanOfferPorts, 'global' | 'show' | 'setPodman'>;
  /** Rancher Desktop on this host: found, read and started through `rdctl`; a host without it neither starts nor offers it. */
  rancher?: RancherPorts;
  /** The Podman machine of a Podman program, on a host whose Podman has one: none for any other host. */
  podmanMachine?(program: string): PodmanPorts | undefined;
  /** What the offers of Rancher Desktop need of the editor; a host without it never offers. */
  rancherOffer?: Pick<
    RancherOfferPorts,
    'global' | 'show' | 'openDocumentation'
  >;
  /** What the offer to start Docker Desktop for Linux needs of the editor; a host without it never offers. */
  desktopLinuxOffer?: Pick<OfferPorts, 'global' | 'show'>;
  /** The window that triggered the check, when it can have a remote: its engine error is the already-remote dialog. */
  remote?: RemoteWindowPorts;
  /** Marks a step of the check in the log with the time since the check started (`engineCheckStamper`); none marks nothing. */
  stamp?(step: string): void;
}

/** The stamper of one check: each call logs `engine check: <step> +<n> ms`, `n` counting from this call. */
export function engineCheckStamper(
  logger: Logger,
  clock: () => number,
): (step: string) => void {
  const startedAt = clock();
  return step => {
    logger.debug(`engine check: ${step} +${String(clock() - startedAt)} ms`);
  };
}

/** Marks `step` when the dependencies carry a stamper. */
function stamped(dependencies: PreflightDependencies, step: string): void {
  dependencies.stamp?.(step);
}

/** How the first check ended for its caller: the window may go on, or it must not. */
export type FirstCheckResult = 'proceed' | 'stopped';

/** How the first check ended for a picker that opened while it ran: a pass, a dialog's "Ignore", or a stop. */
export type FirstCheckEnd = 'passed' | 'ignored' | 'stopped';

/** What a query printed, spelled the way the log names it: the exit status, or the code of a failed spawn. */
function exitText(result: QueryResult): string {
  if (result.kind === 'failed') {
    return /\bE[A-Z]+\b/.exec(result.detail)?.[0] ?? 'failed';
  }
  return result.status === undefined ? 'signal' : String(result.status);
}

/** Runs one query with the check's timer, and logs it. */
async function query(
  dependencies: PreflightDependencies,
  executable: Extract<Executable, {kind: 'spawn'}>,
  argv: readonly string[],
  cancellation: AbortSignal,
  started?: () => void,
): Promise<QueryResult> {
  const deadline = queryDeadline(
    (milliseconds, callback) => dependencies.setTimer(milliseconds, callback),
    cancellation,
    dependencies.boxes,
  );
  const startedAt = dependencies.clock();
  const words = argv.join(' ');
  stamped(dependencies, `spawn ${words}`);
  const outcome = await dependencies.engineFor(executable.file).run(
    argv,
    {kind: 'none'},
    {
      cancellation: deadline.signal,
      started: () => {
        stamped(dependencies, `spawned ${words}`);
        started?.();
      },
    },
  );
  stamped(dependencies, `exited ${words}`);
  deadline.stop();
  const result: QueryResult =
    outcome.kind === 'failed'
      ? outcome
      : {...outcome, timedOut: deadline.timedOut()};
  dependencies.logger.debug(
    `docker: ${argv.join(' ')} → ${exitText(result)} (${String(dependencies.clock() - startedAt)} ms)`,
  );
  if (result.kind === 'failed' && /\bENOENT\b/.test(result.detail)) {
    dependencies.logger.warn(
      `${executable.written} was not found; PATH: ${dependencies.searchPath()}`,
    );
  }
  return result;
}

/** Whether a query ran to an exit of 0 in time. */
function succeeded(result: QueryResult): boolean {
  return result.kind === 'ran' && !result.timedOut && result.status === 0;
}

/** What choosing a button does; resolves what the caller does next. */
async function chosen(
  dependencies: PreflightDependencies,
  button: EngineButton | undefined,
): Promise<FirstCheckResult> {
  if (button === undefined) {
    return 'stopped';
  }
  const {action} = button;
  if (action === 'ignore') {
    return 'proceed';
  }
  if (action === 'showLog') {
    dependencies.dialogs.revealLog();
    return 'stopped';
  }
  if (action === 'close') {
    return 'stopped';
  }
  if (action === 'installInWSL') {
    await dependencies.dialogs.installInWSL();
    return 'stopped';
  }
  await dependencies.dialogs.openExternal(BUTTON_LINKS[action]);
  return 'stopped';
}

/** Shows the modal error dialog, and does what the chosen button does; resolves what the caller does next. */
async function shown(
  dependencies: PreflightDependencies,
  dialog: EngineDialog,
): Promise<FirstCheckResult> {
  const closes = dialog.buttons.some(button => button.action === 'close');
  const label =
    dialog.icon === 'error' && !closes
      ? await dependencies.dialogs.showError(
          dialog.message,
          dialog.detail,
          dialog.buttons.map(button => button.label),
        )
      : await dependencies.dialogs.showModal(
          dialog.icon,
          dialog.message,
          dialog.detail,
          dialog.buttons.map(button => ({
            title: button.label,
            isCloseAffordance: button.action === 'close',
          })),
        );
  return chosen(
    dependencies,
    dialog.buttons.find(button => button.label === label),
  );
}

/** The provider in use, read from the setting, the Docker CLI's context and endpoint, and the machine. */
async function providerOf(
  dependencies: PreflightDependencies,
  desktop: DesktopPorts,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<EngineProvider> {
  return providerInUse({
    dockerPath: dependencies.dockerPath(),
    context: await currentContext(dependencies, base, cancellation),
    endpoint: await dependencies.endpoint?.(base, cancellation),
    dockerHost: dependencies.dockerHost?.(),
    platform: dependencies.platform,
    desktopInstalled: await desktop.installed(),
  });
}

/**
 * Runs `check` once, or, on a host that can start Docker Desktop or Rancher Desktop, as the check of the check-and-start
 * step, which says how it ended; a host that starts neither has no end to tell. `accepted` is the provider the user
 * chose in an offer, which is then the one in use whatever the machine says.
 */
async function checkedOrStarted(
  dependencies: PreflightDependencies,
  base: string | undefined,
  check: (signal: AbortSignal) => Promise<CheckResult>,
  cancellation: AbortSignal,
  accepted?: EngineProvider,
  podman?: PodmanPorts,
): Promise<CheckAndStartOutcome | undefined> {
  const {rancher} = dependencies;
  const {desktop: unstamped} = dependencies;
  if (unstamped === undefined) {
    await check(cancellation);
    return undefined;
  }
  const desktop = {
    ...unstamped,
    installed: async () => {
      const installed = await unstamped.installed();
      stamped(dependencies, 'installed');
      return installed;
    },
  };
  return checkAndStart(
    {
      ...desktop,
      check,
      provider: signal =>
        accepted === undefined
          ? providerOf(dependencies, desktop, base, signal)
          : Promise.resolve(accepted),
      ...(rancher === undefined ? {} : {rancher}),
      ...(podman === undefined ? {} : {podman}),
    },
    cancellation,
  );
}

/** The Podman machine of the program the check runs, when the check runs on this machine: a check in a distro or on a remote host has no machine of this client's to start. */
function machineOf(
  dependencies: PreflightDependencies,
  executable: Executable,
): PodmanPorts | undefined {
  const host =
    dependencies.checkHost ?? checkHostOf(dependencies.remote?.remoteName());
  return executable.kind === 'spawn' && host === 'local'
    ? dependencies.podmanMachine?.(executable.file)
    : undefined;
}

/** The arguments of the first check's two queries: the client version, then the structured version. */
const CLIENT_VERSION_ARGUMENTS = ['--version'];
const STRUCTURED_VERSION_ARGUMENTS = ['version', '--format', '{{json .}}'];

/** Logs, at error level, that the daemon did not answer the last query of a first check that ended in an engine error. */
function logEngineError(
  dependencies: PreflightDependencies,
  executable: Executable,
  queries: readonly QueryResult[],
): void {
  const last = queries.at(-1);
  if (last?.kind !== 'ran') {
    return;
  }
  const asked =
    queries.length === 1
      ? CLIENT_VERSION_ARGUMENTS
      : STRUCTURED_VERSION_ARGUMENTS;
  dependencies.logger.error(
    `the Docker daemon did not answer \`${executable.written} ${asked.join(' ')}\`: ${last.stderr.trim().split(/\r?\n/).join('; ')}`,
  );
}

/** The first check's queries: the client version, then, if it ran, the structured version. */
async function firstQueries(
  dependencies: PreflightDependencies,
  executable: Executable,
  cancellation: AbortSignal,
  started?: () => void,
): Promise<QueryResult[]> {
  if (executable.kind !== 'spawn') {
    return [];
  }
  const first = await query(
    dependencies,
    executable,
    CLIENT_VERSION_ARGUMENTS,
    cancellation,
    started,
  );
  return succeeded(first)
    ? [
        first,
        await query(
          dependencies,
          executable,
          STRUCTURED_VERSION_ARGUMENTS,
          cancellation,
        ),
      ]
    : [first];
}

/**
 * The endpoint in effect, looked up under one deadline of the query timeout, so that a lookup that never ends costs the
 * check no more than a query does; `inTime` is false when the deadline cut the lookup off.
 */
async function endpointWithin(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
  started?: () => void,
): Promise<{endpoint: string | undefined; inTime: boolean}> {
  if (dependencies.endpoint === undefined) {
    return {endpoint: undefined, inTime: true};
  }
  const deadline = queryDeadline(
    (milliseconds, callback) => dependencies.setTimer(milliseconds, callback),
    cancellation,
    dependencies.boxes,
  );
  const endpoint = await dependencies.endpoint(base, deadline.signal, started);
  deadline.stop();
  return {endpoint, inTime: !deadline.timedOut()};
}

/** The platform the Docker program runs on: a distro's program of `executeInWSL` is a Linux one, whatever this machine is. */
function programPlatformOf(dependencies: PreflightDependencies): string {
  return dependencies.checkHost === 'settingsDistro'
    ? 'linux'
    : dependencies.platform;
}

/**
 * The first check, before a reload or a picker: the client version, then the structured version. It shows one modal
 * error dialog for any outcome but a pass and resolves `proceed` for a pass and for the dialog's "Ignore", `stopped`
 * otherwise. Nothing is remembered: every call runs both queries again.
 */
export async function firstCheck(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<FirstCheckResult> {
  const end = await firstCheckEnd(dependencies, base, cancellation);
  return end === 'stopped' ? 'stopped' : 'proceed';
}

/** What a dialog's outcome is for a picker that opened while the check ran: only "Ignore" goes on. */
function afterDialog(result: FirstCheckResult): FirstCheckEnd {
  return result === 'proceed' ? 'ignored' : 'stopped';
}

/**
 * The first check for a picker that opens while it runs: `started` is called once the client-version query's process
 * has started, never when the program could not start, and the end tells a pass from a dialog's "Ignore".
 */
export function firstCheckEnd(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
  started?: () => void,
): Promise<FirstCheckEnd> {
  return endOfFirstCheck(dependencies, base, cancellation, started);
}

/** The first check, with the provider an offer made the one in use when the user accepted it. */
async function endOfFirstCheck(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
  started?: () => void,
  accepted?: EngineProvider,
): Promise<FirstCheckEnd> {
  const executable = executableOf(
    dependencies.dockerPath(),
    base,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  if (executable.kind === 'notFound') {
    dependencies.logger.warn(
      executable.relative === true
        ? `dev.containers.dockerPath is not an absolute path: "${executable.written}"`
        : `${executable.written} was not found; PATH: ${dependencies.searchPath()}`,
    );
  }
  stamped(dependencies, 'executable');
  const {endpoint, inTime} = await endpointWithin(
    dependencies,
    base,
    cancellation,
    started,
  );
  stamped(dependencies, 'endpoint');
  const dashHost = dashHostOf(endpoint);
  if (dashHost !== undefined) {
    dependencies.logger.warn(
      `the Docker host over ssh starts with a dash: ${dashHost}`,
    );
    return afterDialog(
      await shown(
        dependencies,
        dashHostDialogOf(dashHost, dependencies.translate),
      ),
    );
  }
  const viaSsh = endpoint !== undefined && sshHostOf(endpoint) !== undefined;
  const seen: {queries: QueryResult[]; outcome: FirstCheckOutcome} = {
    queries: [],
    outcome: 'passed',
  };
  async function check(signal: AbortSignal): Promise<CheckResult> {
    seen.queries = await firstQueries(
      dependencies,
      executable,
      signal,
      started,
    );
    seen.outcome = firstCheckOutcomeOf(executable, seen.queries, viaSsh);
    const last = seen.queries.at(-1);
    return seen.outcome === 'passed'
      ? {passed: true}
      : {passed: false, errorText: last?.kind === 'ran' ? last.stderr : ''};
  }
  let ended: CheckAndStartOutcome | undefined;
  if (inTime || cancellation.aborted) {
    ended = await checkedOrStarted(
      dependencies,
      base,
      check,
      cancellation,
      accepted,
      machineOf(dependencies, executable),
    );
  } else {
    dependencies.logger.warn(
      `the Docker context lookup did not finish in ${String(QUERY_TIMEOUT_MILLISECONDS / 1000)} s`,
    );
    seen.outcome = 'engineError';
  }
  if (cancellation.aborted) {
    return 'stopped';
  }
  stamped(dependencies, 'outcome');
  const structured = seen.queries[1];
  if (
    structured?.kind === 'ran' &&
    succeeded(structured) &&
    apiCheckSkipped(structured.stdout)
  ) {
    dependencies.logger.info(API_CHECK_SKIPPED);
  }
  if (seen.outcome === 'passed') {
    return 'passed';
  }
  if (seen.outcome === 'engineError') {
    logEngineError(dependencies, executable, seen.queries);
  }
  const {remote} = dependencies;
  const remoteName = remote?.remoteName();
  if (
    seen.outcome === 'engineError' &&
    remote !== undefined &&
    remoteName !== undefined
  ) {
    const remoteEnd = await remoteEngineErrorShown({
      ports: remote,
      translate: dependencies.translate,
      openExternal: dependencies.dialogs.openExternal.bind(
        dependencies.dialogs,
      ),
      again: () => firstCheck(dependencies, base, cancellation),
    });
    return afterDialog(remoteEnd);
  }
  const place = missingCliPlaceOf(
    dependencies.checkHost ?? checkHostOf(remoteName),
    dependencies.platform,
  );
  if (
    seen.outcome === 'notFound' &&
    place === 'windows' &&
    dependencies.windowsReport !== undefined
  ) {
    for (const line of await dependencies.windowsReport(cancellation)) {
      dependencies.logger.info(line);
    }
  }
  if (
    seen.outcome === 'notFound' &&
    executable.written === DEFAULT_PROGRAM &&
    remoteName === undefined &&
    (await podmanOffered(dependencies, cancellation)) === 'usePodman'
  ) {
    return firstCheckEnd(dependencies, base, cancellation, started);
  }
  if (
    seen.outcome === 'engineError' &&
    accepted === undefined &&
    remoteName === undefined &&
    (await desktopLinuxStarted(
      dependencies,
      base,
      executable,
      seen.queries.at(-1),
      cancellation,
    ))
  ) {
    return endOfFirstCheck(
      dependencies,
      base,
      cancellation,
      started,
      'dockerDesktopLinux',
    );
  }
  if (
    seen.outcome === 'engineError' &&
    accepted === undefined &&
    executable.written === DEFAULT_PROGRAM &&
    (await rancherStarted(dependencies, ended, check, cancellation)) ===
      'started'
  ) {
    return endOfFirstCheck(dependencies, base, cancellation, started);
  }
  const dialog = dialogOf(
    seen.outcome,
    executable.written,
    dependencies.translate,
    place,
  );
  stamped(dependencies, 'dialog');
  return afterDialog(await shown(dependencies, dialog));
}

/** A shared answer: a call that comes while another is in flight for the same ports waits for that one's answer. */
function sharedOf<Answer>(): (
  ports: object,
  make: () => Promise<Answer>,
) => Promise<Answer> {
  const flights = new WeakMap<object, Promise<Answer>>();
  return (ports, make) => {
    const known = flights.get(ports);
    if (known !== undefined) {
      return known;
    }
    const flight = make().finally(() => {
      flights.delete(ports);
    });
    flights.set(ports, flight);
    return flight;
  };
}

/** The offers of Podman in flight: checks that find Docker missing at once ask one message. */
const podmanFlight = sharedOf<'usePodman' | 'declined'>();

/** The offers of Docker Desktop for Linux in flight. */
const desktopLinuxFlight = sharedOf<boolean>();

/** The answer to the offer of Podman, which is one message however many checks find Docker missing at once; none for a host with no offer. */
function podmanOffered(
  dependencies: PreflightDependencies,
  cancellation: AbortSignal,
): Promise<'usePodman' | 'declined'> {
  const ports = dependencies.podmanOffer;
  return ports === undefined
    ? Promise.resolve('declined')
    : podmanFlight(ports, () =>
        podmanOffer(
          {
            ...ports,
            translate: dependencies.translate,
            logger: dependencies.logger,
          },
          () => podmanRuns(dependencies, cancellation),
        ),
      );
}

/**
 * Whether Docker Desktop for Linux was started on the user's word: on Linux, with no provider in use, a daemon that is
 * down and Docker Desktop for Linux installed, one message asks, and "Start Docker Desktop" makes `desktop-linux` the
 * current context. A context that does not exist yet is made by Docker Desktop's own first start, which also makes it
 * current, so a refusal of `docker context use` is no end of the offer.
 */
async function desktopLinuxStarted(
  dependencies: PreflightDependencies,
  base: string | undefined,
  executable: Executable,
  last: QueryResult | undefined,
  cancellation: AbortSignal,
): Promise<boolean> {
  const {desktop, desktopLinuxOffer: ports} = dependencies;
  if (
    ports === undefined ||
    desktop === undefined ||
    executable.kind !== 'spawn' ||
    dependencies.platform !== 'linux' ||
    last?.kind !== 'ran' ||
    !daemonDownText(last.stderr)
  ) {
    return false;
  }
  return desktopLinuxFlight(ports, async () => {
    const answered = await desktopLinuxOffered(
      {...ports, translate: dependencies.translate},
      async () =>
        (await providerOf(dependencies, desktop, base, cancellation)) ===
          'none' && (await desktop.installed()),
    );
    if (answered) {
      await query(
        dependencies,
        executable,
        ['context', 'use', DESKTOP_LINUX_CONTEXT],
        cancellation,
      );
    }
    return answered;
  });
}

/**
 * What follows the end of a failed check for Rancher Desktop: its message, once however many checks fail at once, and
 * its start when it is accepted; `declined` for a host that has none and for a check that did not fail with a provider read.
 */
async function rancherStarted(
  dependencies: PreflightDependencies,
  ended: CheckAndStartOutcome | undefined,
  check: (signal: AbortSignal) => Promise<CheckResult>,
  cancellation: AbortSignal,
): Promise<'started' | 'declined'> {
  const {rancher, rancherOffer: offer} = dependencies;
  if (
    rancher === undefined ||
    offer === undefined ||
    ended?.kind !== 'failed' ||
    ended.provider === undefined
  ) {
    return 'declined';
  }
  return rancherFlow(
    {rancher, offer: {...offer, translate: dependencies.translate}},
    ended.provider,
    ended.errorText,
    check,
    cancellation,
  );
}

/** Whether `podman` starts on this machine, which its `--version` tells; a Podman that is not there is no news. */
async function podmanRuns(
  dependencies: PreflightDependencies,
  cancellation: AbortSignal,
): Promise<boolean> {
  const podman = executableOf(
    PODMAN_PROGRAM,
    undefined,
    programPlatformOf(dependencies),
    PODMAN_PROGRAM,
    dependencies.programSearch,
  );
  if (podman.kind !== 'spawn') {
    return false;
  }
  const deadline = queryDeadline(
    (milliseconds, callback) => dependencies.setTimer(milliseconds, callback),
    cancellation,
    dependencies.boxes,
  );
  const outcome = await dependencies
    .engineFor(podman.file)
    .run(['--version'], {kind: 'none'}, {cancellation: deadline.signal});
  deadline.stop();
  return outcome.kind === 'ran' && !deadline.timedOut() && outcome.status === 0;
}

/**
 * The second check, inside the resolve: the full version query. It shows nothing; a failure carries the id of the text
 * that names its reason.
 */
export async function secondCheck(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<SecondCheckOutcome> {
  const executable = executableOf(
    dependencies.dockerPath(),
    base,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  if (executable.kind === 'notFound') {
    return secondCheckOutcomeOf(executable, {kind: 'failed', detail: ''});
  }
  const program = executable;
  let latest: SecondCheckOutcome = {kind: 'passed'};
  async function check(signal: AbortSignal): Promise<CheckResult> {
    const result = await query(dependencies, program, ['version'], signal);
    latest = secondCheckOutcomeOf(executable, result);
    return latest.kind === 'passed'
      ? {passed: true}
      : {passed: false, errorText: result.kind === 'ran' ? result.stderr : ''};
  }
  await checkedOrStarted(
    dependencies,
    base,
    check,
    cancellation,
    undefined,
    machineOf(dependencies, executable),
  );
  return latest;
}

/**
 * Whether the Docker CLI that `dev.containers.dockerPath` names starts: a program that runs, whatever it answers, and not
 * one that is absent or cannot be started. No folder is read, so a relative value names no program.
 */
export async function dockerResolves(
  dependencies: PreflightDependencies,
  cancellation: AbortSignal,
): Promise<boolean> {
  const executable = executableOf(
    dependencies.dockerPath(),
    undefined,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  return (
    executable.kind === 'spawn' &&
    (await query(dependencies, executable, ['--version'], cancellation))
      .kind === 'ran'
  );
}

/** The result of one query, or none when docker was not found. */
async function resultOf(
  dependencies: PreflightDependencies,
  base: string | undefined,
  argv: readonly string[],
  cancellation: AbortSignal,
  started?: () => void,
): Promise<QueryResult | undefined> {
  const executable = executableOf(
    dependencies.dockerPath(),
    base,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  return executable.kind === 'spawn'
    ? query(dependencies, executable, argv, cancellation, started)
    : undefined;
}

/** What a query printed, or none when docker was not found, did not finish in time, or exited with a status other than 0. */
async function printed(
  dependencies: PreflightDependencies,
  base: string | undefined,
  argv: readonly string[],
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const result = await resultOf(dependencies, base, argv, cancellation);
  return result?.kind === 'ran' && succeeded(result)
    ? result.stdout
    : undefined;
}

/** What the daemon has, from `docker info`; none when it can't be read. */
export async function daemonFigures(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<DaemonFigures | undefined> {
  const text = await printed(
    dependencies,
    base,
    ['info', '--format', '{{json .}}'],
    cancellation,
  );
  return text === undefined ? undefined : daemonFiguresOf(text);
}

/**
 * Why `image` is not in the engine's local store: the first line of the failing inspect's message. None when the image
 * is local, or when the engine could not be asked or did not answer in time. The name goes after `--`, so one that
 * starts with a dash is a name and not an option; it is the configuration's own text, with no `${...}` substituted.
 */
export async function imageMissingReason(
  dependencies: PreflightDependencies,
  base: string | undefined,
  image: string,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const result = await resultOf(
    dependencies,
    base,
    ['image', 'inspect', '--format', '{{.Id}}', '--', image],
    cancellation,
  );
  if (result?.kind !== 'ran' || result.timedOut || result.status === 0) {
    return undefined;
  }
  const [first = ''] = result.stderr.trim().split('\n');
  return first === '' ? `exit status ${String(result.status)}` : first;
}

/**
 * What the label of the container made for the folder and the configuration records of the daemon's requirements; none
 * when there is no such container or the label can't be read.
 */
export async function containerRequirements(
  dependencies: PreflightDependencies,
  base: string | undefined,
  identity: {folder: string; configFile: string},
  cancellation: AbortSignal,
): Promise<HostRequirements | undefined> {
  const listed = await printed(
    dependencies,
    base,
    [
      'ps',
      '-a',
      '-q',
      ...idLabels(identity.folder, identity.configFile).flatMap(label => [
        '--filter',
        `label=${label}`,
      ]),
    ],
    cancellation,
  );
  const [containerId] = (listed ?? '')
    .split('\n')
    .filter(line => line.trim() !== '');
  if (containerId === undefined) {
    return undefined;
  }
  const label = await printed(
    dependencies,
    base,
    [
      'inspect',
      '--format',
      '{{index .Config.Labels "devcontainer.metadata"}}',
      containerId.trim(),
    ],
    cancellation,
  );
  return label === undefined || label.trim() === ''
    ? undefined
    : requirementsOfLabel(label);
}

/** What `docker context show` says: the current context, that the engine has no contexts, or nothing usable. */
export type ContextState =
  {kind: 'context'; name: string} | {kind: 'noContexts'} | {kind: 'unreadable'};

/**
 * What the engine says of its current context. An engine without the command (Podman exits 125) has no contexts: that
 * is no news. A spawn that failed, or a query that did not finish in time, still is.
 */
export async function contextState(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
  started?: () => void,
): Promise<ContextState> {
  const executable = executableOf(
    dependencies.dockerPath(),
    base,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  if (executable.kind === 'spawn') {
    const result = await query(
      dependencies,
      executable,
      ['context', 'show'],
      cancellation,
      started,
    );
    if (succeeded(result) && result.kind === 'ran') {
      return {kind: 'context', name: result.stdout.trim()};
    }
    const missing =
      result.kind === 'ran' && !result.timedOut && result.status !== undefined;
    dependencies.logger[missing ? 'debug' : 'warn'](
      `the Docker context could not be read: ${exitText(result)}`,
    );
    return missing ? {kind: 'noContexts'} : {kind: 'unreadable'};
  }
  dependencies.logger.warn('the Docker context could not be read: not found');
  return {kind: 'unreadable'};
}

/** The name of the current Docker context, or undefined for the default one or when it can't be read. */
export async function currentContext(
  dependencies: PreflightDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const state = await contextState(dependencies, base, cancellation);
  return state.kind === 'context' &&
    state.name !== '' &&
    state.name !== 'default'
    ? state.name
    : undefined;
}

/** The endpoint the Docker context `name` (the default one when empty) points to, or undefined when it can't be read. */
export async function contextEndpoint(
  dependencies: PreflightDependencies,
  base: string | undefined,
  name: string,
  cancellation: AbortSignal,
  started?: () => void,
): Promise<string | undefined> {
  const result = await resultOf(
    dependencies,
    base,
    [
      'context',
      'inspect',
      name === '' ? 'default' : name,
      '--format',
      '{{json .Endpoints.docker.Host}}',
    ],
    cancellation,
    started,
  );
  if (result === undefined) {
    return undefined;
  }
  if (!succeeded(result) || result.kind !== 'ran') {
    dependencies.logger.debug(
      `the Docker context's endpoint could not be read: ${exitText(result)}`,
    );
    return undefined;
  }
  try {
    const endpoint: unknown = JSON.parse(result.stdout.trim());
    return typeof endpoint === 'string' ? endpoint : undefined;
  } catch {
    return undefined;
  }
}

/** What the Compose check needs besides what the engine checks do. */
export interface ComposeCheckDependencies extends PreflightDependencies {
  /** `dev.containers.dockerComposePath` as the editor reports it now. */
  composePath(): unknown;
}

/** The Compose that a configuration in `base` runs with now; nothing is shown. */
export function composeRoute(
  dependencies: ComposeCheckDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<ComposeRoute> {
  const docker = executableOf(
    dependencies.dockerPath(),
    base,
    programPlatformOf(dependencies),
    undefined,
    dependencies.programSearch,
  );
  return composeRouteOf(
    {
      docker:
        docker.kind === 'spawn'
          ? dependencies.engineFor(docker.file)
          : undefined,
      engineFor: file => dependencies.engineFor(file),
      composePath: () => dependencies.composePath(),
      base,
      platform: dependencies.platform,
      logger: dependencies.logger,
    },
    cancellation,
  );
}

/**
 * The check of Compose before a reload, for a Compose configuration: it shows one modal error dialog when no Compose
 * can be used, and resolves `proceed` when one can, `stopped` otherwise. Nothing is remembered: every call resolves
 * Compose again.
 */
export async function composeCheck(
  dependencies: ComposeCheckDependencies,
  base: string | undefined,
  cancellation: AbortSignal,
): Promise<FirstCheckResult> {
  const route = await composeRoute(dependencies, base, cancellation);
  if (cancellation.aborted) {
    return 'stopped';
  }
  if (route.kind === 'plugin' || route.kind === 'standalone') {
    return 'proceed';
  }
  const dialog = composeDialogOf(route, dependencies.translate);
  return shown(dependencies, dialog);
}
