/**
 * @fileoverview The resolver host: the one place where an extension's connector meets the editor's remote authority
 * resolution. For each resolve the editor asks, it decodes the authority, runs the connector with progress the user
 * sees, hands the editor the connection, or turns a failure into the editor's own errors by the fixed order of the
 * failure mapping. It follows the window's connection, and calls the connector's cancel only when the window is torn
 * down. The editor, the progress and the failure dialogs are behind ports.
 */

import {decodeAuthority} from '../codecs/registry.ts';
import type {DecodedTarget, Family} from '../codecs/types.ts';
import type {Connected, Failed} from '../connector/results.ts';
import {
  type ConnectionState,
  ConnectionTracker,
  type LastResolve,
} from './connection-state.ts';
import {mapFailure} from './failure-mapping.ts';

/** The authority of a folder URI, percent-decoded as the codecs read it, or none for a path or an unreadable URI. */
function authorityOfUri(uri: string): string | undefined {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(uri)?.[1];
  if (authority === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(authority);
  } catch {
    return undefined;
  }
}

/** The outer hop that the authority of the window's own folder has for the family of `decoded`, when it has one. */
function outerOfFolder(
  decoded: DecodedTarget,
  workspace: string | undefined,
): DecodedTarget | undefined {
  const authority =
    workspace === undefined ? undefined : authorityOfUri(workspace);
  return authority === undefined
    ? undefined
    : outerOfAuthority(decoded.family, authority);
}

/** The outer hop of `authority` when it is one of the container family `family` that carries one. */
function outerOfAuthority(
  family: DecodedTarget['family'],
  authority: string,
): DecodedTarget | undefined {
  const window = decodeAuthority(authority);
  return 'malformed' in window ||
    window.family !== family ||
    !('payload' in window.target)
    ? undefined
    : window.target.outer;
}

/**
 * The outer hop of the window's own authority, when that authority is exactly the one the editor handed over followed
 * by `@` and the hop: a window whose resolve nests in another has no folder yet to carry it.
 */
function outerOfWindow(
  decoded: DecodedTarget,
  handed: string,
  windowAuthority: string | undefined,
): DecodedTarget | undefined {
  return windowAuthority?.startsWith(`${handed}@`) === true
    ? outerOfAuthority(decoded.family, windowAuthority)
    : undefined;
}

/**
 * The target of a container authority the editor handed over with the exec server of its outer hop, and without the
 * hop itself (the editor resolves that one on its own): it carries the outer hop that the authority of the window's
 * own folder still has, and with no folder the one of the window's own authority. Any other target, and a window with
 * no such hop, stay as they are.
 */
function nestedInWindow(
  decoded: DecodedTarget,
  execServer: ExecServerHandle | undefined,
  window: {
    workspace: string | undefined;
    authority: string | undefined;
    handed: string;
  },
): DecodedTarget {
  const {target} = decoded;
  if (
    execServer === undefined ||
    !('payload' in target) ||
    target.outer !== undefined
  ) {
    return decoded;
  }
  const outer =
    outerOfFolder(decoded, window.workspace) ??
    outerOfWindow(decoded, window.handed, window.authority);
  return outer === undefined
    ? decoded
    : {...decoded, target: {...target, outer}};
}

/** The stages of a connect the user is shown, named by the connector. */
export type PhaseName =
  | 'initializing'
  | 'waitingForOtherWindow'
  /** The host's lock is held by another connect; the stage carries `retry`. */
  | 'waitingForHostLock'
  | 'downloading'
  | 'downloadingLocally'
  | 'copyingWithScp'
  | 'installing'
  | 'settingUpTunnel'
  | 'waitingForForwarding'
  | 'startingServer'
  /** A clone of a repository into a volume, before its container is made. */
  | 'cloningRepository'
  /** The resolve's first visible stage, which has no text: the progress opens with the title alone. */
  | 'opened'
  | 'runningPreconnectScript'
  | 'serverDownloadPercent'
  /** The probe that starts the distro before its server is installed. */
  | 'startingSubsystem'
  /** Unpacking the server archive; the stage carries `percent`. */
  | 'unpackingPercent'
  /** Downloading the server archive in the distro; the stage carries `percent`. */
  | 'downloadingInDistro'
  | 'unpackingServer';

/** The latest the progress opens after a resolve starts. */
const PROGRESS_FALLBACK_MILLISECONDS = 1500;

/** The longest a resolve waits for its progress to close before it returns or throws, so that a stuck one holds nothing. */
const PROGRESS_CLOSE_MILLISECONDS = 2000;

/** How long core keeps a notification progress on screen at the least, with a margin for the message to reach the workbench. */
export const PROGRESS_SHOWN_MILLISECONDS = 1000;

/** A stage the connector reports, with the share downloaded for `serverDownloadPercent`. */
export interface ConnectPhase {
  name: PhaseName;
  percent?: number;
  /** For `waitingForHostLock`: the attempts that found the host lock held so far. */
  retry?: number;
  /** Whether the progress shows the "(details)" link in front of this stage's text. */
  details?: boolean;
  /** Sets the text the progress shows without opening it; a stage that is not quiet opens it. */
  quiet?: true;
  /**
   * The bar's position from 0 to 100 that the connector names, for a family with `barFromConnector`: only the connector
   * knows whether this connect downloaded.
   */
  barPosition?: number;
  /** The title the progress opens with, for a family with `titleFromConnector`. */
  progressTitle?: string;
}

/** What the connector is asked to connect to. */
export interface ConnectInput {
  target: DecodedTarget['target'];
  /** The payload exactly as the authority wrote it. */
  rawHostString: string;
  attempt: number;
  /** Whether this window was connected before, so that the editor is reconnecting rather than connecting. */
  isReconnection: boolean;
  windowId: string;
  /** The window's folder or workspace, if it has one. */
  windowWorkspace: string | undefined;
  /**
   * The outer authority's exec server that the editor handed this resolve, for an authority nested in another; absent
   * when it handed none. It is for this attempt alone: the host keeps none between attempts.
   */
  execServer?: ExecServerHandle;
}

/** What ended a connect: the user's Cancel on the progress notification, or the window's resolver being disposed. */
export type CancelSource = 'progress' | 'dispose';

/**
 * An exec server as the editor takes it from a resolver. Its shape is the editor's (the proposed `resolvers` API), which
 * this package needs no types of, so the host holds it as an object and the editor adapter gives it its type.
 */
export type ExecServerHandle = object;

/** What an extension supplies: its own way to connect, and the events it reports on the way. */
export interface Connector {
  connect(input: ConnectInput): Promise<Connected | Failed>;
  /**
   * The exec server of the window, for an authority the editor asks for one: the window's own connection serves it, or
   * a connect made for it alone when the window has none (a window nested in this authority). An extension that serves
   * no exec server leaves it off.
   */
  execServer?(
    input: ConnectInput,
  ): Promise<{execServer: ExecServerHandle} | Failed>;
  /** Ends prompts and processes. The host calls it only when the window is torn down, or on the user's Cancel. */
  cancel(source?: CancelSource): void;
  /** Shows the detail of the connect, as the log. */
  revealDetails(): void;
  onPhase(listener: (phase: ConnectPhase) => void): () => void;
  onTransportLost(listener: () => void): () => void;
  onTransportClosed(listener: () => void): () => void;
}

/**
 * What the user's failure dialog decided for the window. `closeRemote` closes the remote and leaves the resolve pending
 * until the window is replaced, so that no "Disconnected" state shows in between; a close that fails falls back to
 * the editor's "not available" error.
 */
export type PresenterOutcome = 'handled' | 'reload' | 'closeRemote';

/** What an extension supplies to tell the user of a failure. */
export interface FailurePresenter {
  present(failed: Failed): Promise<PresenterOutcome>;
  /** The text the failure's dialog shows, which a failure that is told some other way carries as its message. */
  textOf?(failed: Failed): string;
}

/** What the editor takes of a resolved connection. */
export interface ResolvedConnection {
  host: string;
  port: number;
  connectionToken: string;
  extensionHostEnv: Readonly<Record<string, string | null>>;
  environmentTunnels: readonly unknown[];
  isTrusted?: boolean;
}

/** What the editor calls on a registered resolver. */
export interface EditorResolver {
  resolve(
    authority: string,
    context: {resolveAttempt: number; execServer?: ExecServerHandle},
  ): Promise<ResolvedConnection>;
  /**
   * The exec server of an authority that is a midpoint of a nested one, or that an extension asks for with
   * `getRemoteExecServer`; the editor asks again on every resolve attempt and every use, and keeps none.
   */
  resolveExecServer?: (
    authority: string,
    context: {resolveAttempt: number; execServer?: ExecServerHandle},
  ) => Promise<ExecServerHandle>;
  /** What a URI of this window stands for, for a family that maps one (windows contracts §3.2). */
  canonicalPath?: (
    authority: string,
    path: string,
  ) => Promise<CanonicalAnswer | undefined>;
}

/**
 * What a URI of a window stands for (windows contracts §3.2): a local path, or a URI of the family's own scheme that
 * names no local path.
 */
type CanonicalAnswer =
  string | {scheme: string; authority: string; path: string};

/** What the progress shows and how the user can act on it. */
export interface ProgressRequest {
  title: string;
  cancellable: boolean;
  onCancel: () => void;
  onDetails: () => void;
}

/** A report of the progress: the stage's text, whether it carries the details link, the bar's increment and the stage's name. */
export type ProgressUpdate = (
  title: string,
  details: boolean,
  increment?: number,
  stage?: PhaseName,
) => void;

/** Progress the user sees while a connect runs. */
export interface ProgressPort {
  withProgress<Result>(
    request: ProgressRequest,
    task: (update: ProgressUpdate) => Promise<Result>,
  ): Promise<Result>;
}

/** What the host needs of the editor. */
export interface ResolverEditor {
  registerRemoteAuthorityResolver(
    authorityPrefix: string,
    resolver: EditorResolver,
  ): {dispose(): void};
  progress: ProgressPort;
  /** Calls `callback` once after `milliseconds`; the returned function cancels it. */
  startTimer(milliseconds: number, callback: () => void): () => void;
  /** The editor's error for an authority that cannot be resolved; `handled` tells it nothing more is to be shown. */
  notAvailable(message: string | undefined, handled: boolean): Error;
  /** The editor's error for one that may be tried again. */
  temporarilyNotAvailable(message: string | undefined): Error;
  windowId(): string;
  windowWorkspace(): string | undefined;
  /** The full authority of the window, as the editor's environment has it, before any folder is open. */
  windowAuthority(): string | undefined;
  reloadWindow(): PromiseLike<unknown>;
  closeRemote(): PromiseLike<unknown>;
}

/** What an extension decides about its resolver. */
export interface ResolverOptions {
  family: Family;
  connector: Connector;
  presenter: FailurePresenter;
  /** Where the host writes the one line a window that is leaving gets; none writes nothing. */
  log?: {info(message: string): void};
  /** Whether the progress offers Cancel. */
  cancellable: boolean;
  /** Whether a connection the connector calls trusted is passed to the editor as trusted. */
  allowsTrust: boolean;
  /**
   * Whether the progress is determinate while it shows a stage: the reports of a stage then carry an `increment`, the
   * share downloaded during the server download and 0 otherwise. A family that leaves it off reports no increment.
   */
  determinateStages?: boolean;
  /** The text of a stage, in the display language and the extension's wording. */
  titleOf(phase: ConnectPhase, target: DecodedTarget): string;
  /** The title the progress starts with; a family with `titleFromConnector` is never asked. */
  startTitle(target: DecodedTarget): string;
  /**
   * Whether an authority of this family that the registry calls malformed, a bad outer hop included, is answered with
   * the editor's handled error and nothing more: no connector call, no stage, no progress and no presenter. An authority
   * of another family stays unhandled.
   */
  malformedHandled?: boolean;
  /**
   * Whether a stage whose text is empty is reported as an empty message, so that the progress shows its title alone. A
   * family that leaves it off adds no report for such a stage.
   */
  emptyStageClearsText?: boolean;
  /**
   * Whether the bar is the connector's: each report carries the increment from the bar shown so far to the stage's `barPosition`
   * (never a negative one), and a stage without `barPosition` adds none, so the bar is indefinite until the first. It replaces
   * `determinateStages`.
   */
  barFromConnector?: boolean;
  /**
   * Whether the progress takes its title from the connector: it opens only once a stage has carried a `progressTitle`,
   * at the later of the delay and that stage, and keeps that title. A connect that ends first opens none.
   */
  titleFromConnector?: boolean;
  /**
   * Whether a failure for the presenter is presented before the connect's progress is released, so that the progress
   * stays open behind the dialog and closes after the answer.
   */
  presentInsideProgress?: boolean;
  /**
   * Whether a failure for the presenter waits until core has kept the progress on screen for the least time it does,
   * so that the progress is gone when the dialog shows. A family whose criteria time the dialog from the start of the
   * resolve leaves it unset. It must not be set together with `presentInsideProgress`, which presents before the progress is
   * released: this wait would never be reached.
   */
  presentAfterProgressShown?: boolean;
  /**
   * How long after a resolve starts the progress opens, whatever the phases: a phase before it is remembered and the
   * progress opens at the delay with the latest title, and a connect that ends first opens none. A family that leaves it
   * off opens the progress on its first stage that is not quiet, or after the fallback.
   */
  progressDelayMilliseconds?: number;
  /**
   * How long the progress shows only its start title when it opens after a stage was told: the stage is reported after
   * this long, or when the connect ends, so that the opening is seen before the stage's text. A stage told while the
   * progress is open is reported at once. A family that leaves it off reports the stage as the progress opens.
   */
  openingBeatMilliseconds?: number;
  /**
   * The family's canonical mapping, registered as the resolver's `getCanonicalURI` (windows contracts §3.2): the local
   * path a `vscode-remote` URI of this window stands for, a URI of the family's own scheme, or nothing. `warn` logs a
   * mapping that failed.
   */
  canonical?: {
    pathOf(
      uri: {authority: string; path: string},
      decodedTarget: DecodedTarget,
    ): Promise<CanonicalAnswer | undefined>;
    warn(message: string): void;
  };
}

/** Whether the extension registers: the other extension stands in, or the proposal is missing. */
export type Registration =
  | {kind: 'registered'; resolver: ResolverHandle}
  | {kind: 'standing'}
  | {kind: 'proposalMissing'};

/** What a registered resolver offers its extension. */
export interface ResolverHandle {
  /** The window's connection, or nothing before the first resolve starts. */
  currentConnection():
    {decodedTarget: DecodedTarget; state: ConnectionState} | undefined;
  /** How the last settled resolve of this window ended, from the tracker. */
  lastResolve(): LastResolve;
  /** Calls `listener` once, when the first resolve of this extension host settles. */
  onFirstResolveSettled(listener: () => void): void;
  /** Calls `listener` after every resolve of this window settles, the first and each later one, in success or in failure. */
  onResolveSettled(listener: () => void): void;
  /** The window is about to leave its remote: later resolves end at once, handled and silent, until `stay()`. */
  leave(): void;
  /** Puts the resolver back after `leave()`, so the next resolve runs as before. */
  stay(): void;
  /** Stops following the connector, unregisters the resolver and cancels the connect: the window is torn down. */
  dispose(): void;
}

/**
 * The failure a connector that threw becomes, so that a fault of the extension shows as every other failure does: of
 * the kind `unknown`, with the exception's message as its reason, to be told once and not tried again.
 */
function failureOfThrown(caught: unknown): Failed {
  return {
    kind: 'unknown',
    reason: {text: caught instanceof Error ? caught.message : String(caught)},
    retryable: false,
    silent: false,
    userAlreadyNotified: false,
    hints: [],
    diagnostics: [],
  };
}

function isConnected(result: Connected | Failed): result is Connected {
  return 'address' in result;
}

function messageOf(failed: Failed): string | undefined {
  return failed.reason !== undefined && 'text' in failed.reason
    ? failed.reason.text
    : undefined;
}

/** What an extension asks before it registers. */
export interface Readiness {
  /** The stand-down guard: `standing` registers nothing. */
  guard(): Promise<'standing' | 'serving'>;
  /** Whether the editor grants the `resolvers` proposal. */
  resolversGranted(): Promise<boolean>;
}

/** What the host remembers between two resolves of one window. */
interface Memory {
  connectedBefore: boolean;
  settled: boolean;
  listeners: Array<() => void>;
  settledListeners: Array<() => void>;
}

function connectionOf(
  connected: Connected,
  allowsTrust: boolean,
): ResolvedConnection {
  return {
    host: connected.address.host,
    port: connected.address.port,
    connectionToken: connected.connectionToken,
    extensionHostEnv: connected.extensionHostEnv,
    environmentTunnels: connected.environmentTunnels,
    ...(connected.trusted && allowsTrust ? {isTrusted: true} : {}),
  };
}

/**
 * Registers the extension's resolver, unless the other extension stands in or the editor does not grant the
 * `resolvers` proposal; in both cases nothing is registered and the caller decides what the user is told. The editor
 * then asks the resolver to resolve, and the answer is the connection or one of the editor's errors, chosen by the
 * failure mapping: temporarily unavailable for a failure that may pass, plain unavailable during a reconnection or
 * for a silent failure, handled when the user has been told already, and otherwise what the extension's presenter
 * decides, awaited before the editor is answered.
 */
export async function registerResolver(
  editor: ResolverEditor,
  options: ResolverOptions,
  readiness: Readiness,
): Promise<Registration> {
  if ((await readiness.guard()) === 'standing') {
    return {kind: 'standing'};
  }
  if (!(await readiness.resolversGranted())) {
    return {kind: 'proposalMissing'};
  }
  const tracker = new ConnectionTracker();
  const memory: Memory = {
    connectedBefore: false,
    settled: false,
    listeners: [],
    settledListeners: [],
  };
  const {connector} = options;
  const state = {disposed: false, leaving: false, queue: Promise.resolve()};

  function applyAndAnnounce(
    event: Parameters<ConnectionTracker['apply']>[0],
  ): void {
    const applied = tracker.apply(event);
    const settling =
      applied.changed &&
      (event.kind === 'resolveSucceeded' || event.kind === 'resolveFailed');
    if (applied.firstResolveSettled) {
      memory.settled = true;
      const listeners = memory.listeners.splice(0);
      for (const listener of listeners) {
        listener();
      }
    }
    if (settling) {
      for (const listener of memory.settledListeners) {
        listener();
      }
    }
  }

  async function errorFor(
    failed: Failed,
    isReconnection: boolean,
  ): Promise<Error> {
    const message = messageOf(failed);
    if (state.disposed) {
      return editor.notAvailable(message, true);
    }
    const outcome = mapFailure({
      kind: failed.kind,
      retryable: failed.retryable,
      isReconnection,
      silent: failed.silent,
      userAlreadyNotified: failed.userAlreadyNotified,
    });
    if (outcome.kind === 'temporarilyNotAvailable') {
      return editor.temporarilyNotAvailable(message);
    }
    if (outcome.kind === 'notAvailable') {
      return editor.notAvailable(message, outcome.handled);
    }
    const decided = await options.presenter.present(failed);
    if (decided === 'reload') {
      await editor.reloadWindow();
    } else if (decided === 'closeRemote') {
      return leavingError(message);
    }
    return editor.notAvailable(message, true);
  }

  /**
   * Closes the remote and then stays pending, so that the window leaves with its resolve unsettled: a rejected resolve
   * would make the editor's indicator show "Disconnected" until the window is replaced. A close that fails gives the
   * editor's "not available" error, so that a window that did not leave is not stuck on "Opening Remote...".
   */
  async function leavingError(message: string | undefined): Promise<Error> {
    try {
      await editor.closeRemote();
    } catch {
      return editor.notAvailable(message, true);
    }
    return new Promise<Error>(() => undefined);
  }

  /** Resolves when `done` settles, or after `milliseconds`, whichever comes first. */
  function closedWithin(
    done: Promise<void>,
    milliseconds: number,
  ): Promise<void> {
    return new Promise<void>(resolve => {
      const cancel = editor.startTimer(milliseconds, resolve);
      void done.then(() => {
        cancel();
        resolve();
      });
    });
  }

  /** A timer of the least time core keeps a progress on screen: its end as a promise, and its stop. */
  function shownTimer(): {done: Promise<void>; stop: () => void} {
    const stops: Array<() => void> = [];
    const done = new Promise<void>(resolve => {
      stops.push(editor.startTimer(PROGRESS_SHOWN_MILLISECONDS, resolve));
    });
    return {
      done,
      stop: () => {
        for (const stop of stops) {
          stop();
        }
      },
    };
  }

  async function connect<Result>(
    decoded: DecodedTarget,
    work: () => Promise<Result>,
    failed: (result: Result) => boolean = () => false,
  ): Promise<Result> {
    let shown:
      | {title: string; details: boolean; staged: boolean; stage: PhaseName}
      | undefined;
    // The connector's bar: the highest position it named, and the sum of the increments reported so far.
    let namedBar: number | undefined;
    let barReported = 0;
    // The title the first stage that carried one gave, and whether the progress is due, for `titleFromConnector`.
    let progressTitle: string | undefined;
    let progressDue = false;
    let report: ProgressUpdate | undefined;
    // The share of the bar added since the last report, and the download percent already counted.
    let unreported = 0;
    let downloaded = 0;
    function barIncrement(stageBar: number | undefined): number | undefined {
      if (stageBar === undefined) {
        return undefined;
      }
      const increment = Math.max(0, stageBar - barReported);
      barReported += increment;
      return increment;
    }
    function incrementOf(stageBar?: number): number | undefined {
      if (options.barFromConnector === true) {
        return barIncrement(stageBar);
      }
      if (!options.determinateStages || shown?.staged !== true) {
        return undefined;
      }
      const increment = unreported;
      unreported = 0;
      return increment;
    }
    // The title and details link the progress shows now, so that a stage that says the same adds no report, unless it
    // carries an increment of the bar.
    let reported: {title: string; details: boolean} | undefined;
    let opened = false;
    let progressDone: Promise<void> | undefined;
    // Resolves once the progress has been on screen for the least time core keeps it.
    let shownLongEnough: {done: Promise<void>; stop: () => void} | undefined;
    const releases: Array<() => void> = [];
    const settled = new Promise<void>(resolve => {
      releases.push(resolve);
    });
    /** Whether a stage is reported: one with text, or an empty one for a family that clears the text with it. */
    function reportable(title: string): boolean {
      return title !== '' || options.emptyStageClearsText === true;
    }
    function open(): void {
      progressDue = true;
      if (
        opened ||
        (options.titleFromConnector === true && progressTitle === undefined)
      ) {
        return;
      }
      opened = true;
      stopTimer();
      shownLongEnough =
        options.presentAfterProgressShown === true ? shownTimer() : undefined;
      progressDone = editor.progress
        .withProgress(
          {
            title: progressTitle ?? options.startTitle(decoded),
            cancellable: options.cancellable,
            onCancel: () => {
              connector.cancel('progress');
            },
            onDetails: () => {
              connector.revealDetails();
            },
          },
          async update => {
            if (
              options.openingBeatMilliseconds !== undefined &&
              shown !== undefined &&
              reportable(shown.title)
            ) {
              await closedWithin(settled, options.openingBeatMilliseconds);
            }
            report = update;
            // A stage with no message adds no step, unless the family clears the text with it: an empty message would
            // blank the text the progress shows.
            if (shown !== undefined && reportable(shown.title)) {
              reported = {title: shown.title, details: shown.details};
              update(
                shown.title,
                shown.details,
                incrementOf(namedBar),
                shown.stage,
              );
            }
            await settled;
          },
        )
        .then(
          () => undefined,
          () => undefined,
        );
    }
    const stopTimer = editor.startTimer(
      options.progressDelayMilliseconds ?? PROGRESS_FALLBACK_MILLISECONDS,
      open,
    );
    const stop = connector.onPhase(phase => {
      const title = options.titleOf(phase, decoded);
      shown = {
        title,
        details: phase.details === true,
        staged: title !== '',
        stage: phase.name,
      };
      if (phase.barPosition !== undefined) {
        namedBar = Math.max(namedBar ?? 0, phase.barPosition);
      }
      const titledNow =
        options.titleFromConnector === true &&
        progressTitle === undefined &&
        phase.progressTitle !== undefined;
      if (titledNow) {
        progressTitle = phase.progressTitle;
      }
      if (phase.name === 'serverDownloadPercent') {
        const percent = phase.percent ?? 0;
        unreported += Math.max(0, percent - downloaded);
        downloaded = Math.max(downloaded, percent);
      }
      if (report !== undefined) {
        const increment = incrementOf(phase.barPosition);
        if (
          reportable(shown.title) &&
          (reported?.title !== shown.title ||
            reported.details !== shown.details ||
            increment !== undefined)
        ) {
          reported = {title: shown.title, details: shown.details};
          report(shown.title, shown.details, increment, shown.stage);
        }
      } else if (
        (phase.quiet !== true &&
          options.progressDelayMilliseconds === undefined) ||
        (titledNow && progressDue)
      ) {
        open();
      }
    });
    let outcome: {result: Result} | undefined;
    try {
      const result = await work();
      outcome = {result};
      return result;
    } finally {
      stop();
      stopTimer();
      for (const release of releases) {
        release();
      }
      if (progressDone !== undefined) {
        await closedWithin(progressDone, PROGRESS_CLOSE_MILLISECONDS);
      }
      if (outcome !== undefined && failed(outcome.result)) {
        await new Promise(resolve => setTimeout(resolve, 3500));
      }
      // Core keeps the progress on screen for at least that long, so a failure dialog waits for it to be gone.
      if (
        outcome !== undefined &&
        failed(outcome.result) &&
        shownLongEnough !== undefined
      ) {
        await shownLongEnough.done;
      } else {
        shownLongEnough?.stop();
      }
    }
  }

  /** The decoded target of an authority this host serves, or the editor's error for one it does not or while it is leaving. */
  function decodedFor(authority: string): DecodedTarget {
    const decoded = decodeAuthority(authority);
    if ('malformed' in decoded) {
      throw editor.notAvailable(
        undefined,
        options.malformedHandled === true &&
          decoded.malformed.family === options.family,
      );
    }
    if (decoded.family !== options.family) {
      throw editor.notAvailable(undefined, false);
    }
    if (state.leaving) {
      throw editor.notAvailable(undefined, true);
    }
    return decoded;
  }

  function inputOf(
    decoded: DecodedTarget,
    context: {resolveAttempt: number; execServer?: ExecServerHandle},
    isReconnection: boolean,
  ): ConnectInput {
    return {
      target: decoded.target,
      rawHostString: decoded.rawHostString,
      attempt: context.resolveAttempt,
      isReconnection,
      windowId: editor.windowId(),
      windowWorkspace: editor.windowWorkspace(),
      ...(context.execServer === undefined
        ? {}
        : {execServer: context.execServer}),
    };
  }

  async function resolveExecServerOne(
    authority: string,
    context: {resolveAttempt: number; execServer?: ExecServerHandle},
    serve: NonNullable<Connector['execServer']>,
  ): Promise<ExecServerHandle> {
    const decoded = nestedInWindow(decodedFor(authority), context.execServer, {
      workspace: editor.windowWorkspace(),
      authority: editor.windowAuthority(),
      handed: authority,
    });
    let result: Awaited<ReturnType<typeof serve>>;
    try {
      result = await connect(decoded, () =>
        serve(inputOf(decoded, context, memory.connectedBefore)),
      );
    } catch (caught) {
      result = failureOfThrown(caught);
    }
    if ('execServer' in result) {
      return result.execServer;
    }
    // The editor shows this error itself, or the extension that asked for the exec server tells the user: the failure's
    // dialog is not shown here, but its text is the error's message.
    throw editor.notAvailable(
      options.presenter.textOf?.(result) ?? messageOf(result),
      false,
    );
  }

  async function resolveOne(
    authority: string,
    context: {resolveAttempt: number; execServer?: ExecServerHandle},
  ): Promise<ResolvedConnection> {
    const decoded = nestedInWindow(decodedFor(authority), context.execServer, {
      workspace: editor.windowWorkspace(),
      authority: editor.windowAuthority(),
      handed: authority,
    });
    const isReconnection = memory.connectedBefore;
    applyAndAnnounce({
      kind: 'resolveStarted',
      target: decoded,
      attempt: context.resolveAttempt,
    });
    async function failedWith(failed: Failed): Promise<Error> {
      // A window that is leaving shows nothing of a failure, so this comes before anything failure-shaped.
      if (failed.leaving === true) {
        options.log?.info(
          'the window is leaving for a local one: its resolve stays pending',
        );
        return leavingError(messageOf(failed));
      }
      applyAndAnnounce({kind: 'resolveFailed'});
      return errorFor(failed, isReconnection);
    }
    // For a family that presents inside the progress, the error is made while the progress is still open.
    let presented: Error | undefined;
    const result = await connect(
      decoded,
      async () => {
        let answer: Connected | Failed;
        try {
          answer = await connector.connect(
            inputOf(decoded, context, isReconnection),
          );
        } catch (caught) {
          answer = failureOfThrown(caught);
        }
        if (options.presentInsideProgress === true && !isConnected(answer)) {
          presented = await failedWith(answer);
        }
        return answer;
      },
      answer => !isConnected(answer),
    );
    if (isConnected(result)) {
      memory.connectedBefore = true;
      applyAndAnnounce({kind: 'resolveSucceeded'});
      return connectionOf(result, options.allowsTrust);
    }
    throw presented ?? (await failedWith(result));
  }

  function queued<Result>(work: () => Promise<Result>): Promise<Result> {
    const turn = state.queue.then(work);
    state.queue = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  const resolver: EditorResolver = {
    resolve: (authority, context) =>
      queued(() => resolveOne(authority, context)),
  };
  const serveExecServer = connector.execServer?.bind(connector);
  if (serveExecServer !== undefined) {
    resolver.resolveExecServer = (authority, context) =>
      queued(() => resolveExecServerOne(authority, context, serveExecServer));
  }
  const {canonical} = options;
  if (canonical !== undefined) {
    resolver.canonicalPath = async (authority, path) => {
      const decoded = decodeAuthority(authority);
      if (!('target' in decoded) || decoded.family !== options.family) {
        return undefined;
      }
      try {
        return await canonical.pathOf({authority, path}, decoded);
      } catch (caught) {
        canonical.warn(
          `the canonical URI of ${authority}${path} could not be mapped: ${String(caught)}`,
        );
        return undefined;
      }
    };
  }
  const registration = editor.registerRemoteAuthorityResolver(
    options.family,
    resolver,
  );
  const stops = [
    connector.onTransportLost(() => {
      applyAndAnnounce({kind: 'transportLost'});
    }),
    connector.onTransportClosed(() => {
      applyAndAnnounce({kind: 'transportClosed'});
    }),
  ];
  return {
    kind: 'registered',
    resolver: {
      currentConnection: () => {
        const current = tracker.current();
        return current === undefined
          ? undefined
          : {decodedTarget: current.target, state: current.state};
      },
      lastResolve: () => tracker.lastResolve(),
      onFirstResolveSettled: listener => {
        if (memory.settled) {
          listener();
        } else {
          memory.listeners.push(listener);
        }
      },
      onResolveSettled: listener => {
        memory.settledListeners.push(listener);
      },
      leave: () => {
        state.leaving = true;
      },
      stay: () => {
        state.leaving = false;
      },
      dispose: () => {
        state.disposed = true;
        for (const stop of stops) {
          stop();
        }
        registration.dispose();
        connector.cancel('dispose');
      },
    },
  };
}
