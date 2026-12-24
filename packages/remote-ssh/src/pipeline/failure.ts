/**
 * @fileoverview What a failed connect looks like to the window, and how each failure of the steps behind it becomes
 * one: the closed list of kinds, the reading of every library's failures, and the rule that says whether the editor
 * should try again.
 */

import type {Failed, FailureReason} from 'lib-authority';
import type {ChannelFailure} from 'lib-host';
import {unpackDetailOf} from 'lib-server';
import type {
  PlanFailure,
  ProbeFailure,
  ScriptStatus,
  StartFailure,
  CliServeError,
  TransferFailure,
} from 'lib-server';
import type {AcquireFailure} from 'lib-helper';
import type {TemplateProblem} from 'lib-product';
import {
  type Classification,
  classify,
  type ConnectionFailure,
  type FailureHint,
  type FailureKind,
} from 'lib-ssh';

/** The kinds of a failed connect: the failures of `ssh` itself and those of the server install and start. */
export type FailedKind =
  | FailureKind
  | 'unsupportedPlatform'
  | 'prerequisiteMissing'
  | 'noServerSource'
  | 'invalidServerTemplate'
  | 'licenceDeclined'
  | 'serverDownload'
  | 'serverInstall'
  | 'serverStart'
  | 'invalidSetting'
  /** The in-effect SSH configuration files cannot be parsed; core's own notification names the problem. */
  | 'configFileUnparsable'
  | 'preconnectFailed'
  /** Another window of the editor held the alias's client install lock for the whole wait. */
  | 'lockTimeout'
  | 'retriesExhausted'
  /** The host cannot serve an exec server: the setting is off, there is no command-line program for it, or it could not be set up. */
  | 'execServerUnavailable'
  /** A manual bootstrap could not start: no archive at its path, an archive the client cannot read, or a Windows host. */
  | 'localBootstrap'
  | 'cancelled';

/** The kind of a failure and the reason it gives, before the connect adds what it knows around it. */
export interface FailureDetail {
  kind: FailedKind;
  /** Absent when the failure has no reason of its own; the window then names only the host. */
  reason?: FailureReason;
  /** What the library said, for the log only; never shown. */
  logDetail?: string;
}

/** The failure a classified run gives: its kind, its reason and its hints, with `ssh`'s exit status when it has one. */
export function ofClassification(
  classification: Classification,
  sshExitStatus?: number,
): FailureDetail & {
  hints: readonly FailureHint[];
  sshExitStatus?: number;
} {
  return {
    kind: classification.kind,
    ...(classification.reason === undefined
      ? {}
      : {reason: classification.reason}),
    hints: classification.hints,
    ...(sshExitStatus === undefined ? {} : {sshExitStatus}),
  };
}

/**
 * The classification of a line of ssh's output that says the client disabled port forwarding to avoid a
 * man-in-the-middle attack (a changed host key under `StrictHostKeyChecking no`), or nothing for any other line.
 */
export function clientRefusal(line: string): Classification | undefined {
  const classified = classify([line], undefined, 'tunnel', 'terminal');
  return classified.hints.some(
    hint => hint.status === 'MitmPortForwardingDisabled',
  )
    ? classified
    : undefined;
}

/** The line ssh prints when the connection to a host it reaches through a proxy timed out: its attempt ends there. */
const PROXIED_TIMEOUT_LINE = /^Connection to \S+ port \d+ timed out$/u;

/** Whether `line` is that line, on a line of its own. */
export function isProxiedTimeoutLine(line: string): boolean {
  return PROXIED_TIMEOUT_LINE.test(line.trim());
}

/** A failure that shows no library text: the library's words go to the log. */
function logged(
  kind: FailedKind,
  logDetail: string | undefined,
  reason?: FailureReason,
): FailureDetail {
  return {
    kind,
    ...(reason === undefined ? {} : {reason}),
    ...(logDetail === undefined || logDetail === '' ? {} : {logDetail}),
  };
}

/** The failure of a client install lock wait that ran out; the log names its summary code. */
export const LOCAL_LOCK_TIMEOUT: FailureDetail = {
  kind: 'lockTimeout',
  reason: {id: 'localLockTimeout'},
  logDetail:
    'Timed out while waiting for the local startup lock (LocalLockTimeout)',
};

/** The reason of a server install that failed: the extension's own text. */
const INSTALL_FAILED: FailureReason = {id: 'S075'};

/** The reason of a host the server's requirements check refused: the extension's own text. */
const PREREQUISITES_MISSING: FailureReason = {id: 'S144'};

/** The reason of a host that could not create the install folder. */
const INSTALL_FOLDER_FAILED: FailureReason = {id: 'S070'};

/** The reason of a server download that failed: the extension's own text. */
const DOWNLOAD_FAILED: FailureReason = {id: 'S043'};

/** The reason of a host that has neither curl nor wget: the extension's own text, which names them. */
const NO_DOWNLOADER: FailureReason = {id: 'S042'};

/**
 * What a failed client download's reason names: `Failed to fetch` for the network, `Server returned <status>` for an
 * HTTP error status, the port's own text for a source that asks for credentials, and the file system's own text for the client's file.
 */
export function localDownloadValue(
  failure: Extract<TransferFailure, {kind: 'localDownload'}>,
): string {
  if (failure.cause === 'httpStatus') {
    return `Server returned ${String(failure.status)}`;
  }
  return failure.cause === 'clientFile' || failure.cause === 'unauthorized'
    ? failure.detail
    : 'Failed to fetch';
}

/** The failure of a host channel: a closed or timed out connection, a cancel, or a copy that did not work. */
export function ofChannel(failure: ChannelFailure): FailureDetail {
  switch (failure.kind) {
    case 'channelClosed':
      return logged('channelClosed', failure.detail);
    case 'timeout':
      return logged('timeout', failure.detail);
    case 'cancelled':
      return {kind: 'cancelled'};
    case 'copyToolMissing':
      return logged('prerequisiteMissing', failure.detail);
    case 'copyFailed':
      return logged('serverInstall', failure.detail, INSTALL_FAILED);
    default:
      return logged('unknown', failure.detail);
  }
}

const STATUS_KINDS: ReadonlyMap<string, FailedKind> = new Map<
  ScriptStatus,
  FailedKind
>([
  ['LockBusy', 'retriesExhausted'],
  ['NoDownloaderAvailable', 'serverDownload'],
  ['UnpackFailed', 'serverInstall'],
  ['ServerDownloadFailed', 'serverDownload'],
  ['CreateInstallDirFailed', 'serverInstall'],
  ['UnsupportedArch', 'unsupportedPlatform'],
  ['UnsupportedPlatform', 'unsupportedPlatform'],
  ['LinuxPrereqs', 'prerequisiteMissing'],
  ['NoBash', 'prerequisiteMissing'],
  ['ServerFailedToStart', 'serverStart'],
]);

/** The hint that the host lock can be kept in the temporary folder, for a lock file the host could not use. */
const LOCK_HINT =
  "The host lock file can't be used here. On a distributed file system such as NFS or AFS, setting remote.SSH.lockfilesInTmp to true keeps the lock in /tmp.";

/** The log text of a write failure: the path and the error, then the hint when the unusable file is a lock outside /tmp. */
function writeDetail(failure: {
  path: string;
  error: string;
  lockInTemporary?: boolean;
}): string {
  const text = `cannot write ${failure.path}: ${failure.error}`;
  return failure.lockInTemporary === false ? `${text}\n${LOCK_HINT}` : text;
}

/** The failure a bootstrap script's status word stands for; a word outside the list is `unknown`. */
function ofStatus(
  status: string,
  writeFailure?: {path: string; error: string; lockInTemporary?: boolean},
): FailureDetail {
  const kind = STATUS_KINDS.get(status) ?? 'unknown';
  if (kind === 'serverDownload') {
    return {kind, reason: DOWNLOAD_FAILED};
  }
  if (kind === 'serverInstall') {
    const reason =
      status === 'CreateInstallDirFailed'
        ? INSTALL_FOLDER_FAILED
        : INSTALL_FAILED;
    return writeFailure === undefined
      ? {kind, reason}
      : logged(kind, writeDetail(writeFailure), reason);
  }
  return {kind};
}

/** The failure of a loop that gave up on a busy host lock, with the lock file when the host named it. */
function ofExhausted(failure: {
  attempts: number;
  lockPath?: string;
}): FailureDetail {
  return logged(
    'retriesExhausted',
    failure.lockPath === undefined
      ? `the host lock was still held after ${String(failure.attempts)} attempts`
      : `the host lock ${failure.lockPath} was still held after ${String(failure.attempts)} attempts`,
  );
}

/** The failure of the host probe. */
export function ofProbe(failure: ProbeFailure): FailureDetail {
  switch (failure.kind) {
    case 'unsupportedPlatform':
      return logged('unsupportedPlatform', `reported: ${failure.reported}`);
    case 'unsupportedArch':
      return logged('unsupportedPlatform', `reported: ${failure.reported}`, {
        id: 'S146',
      });
    case 'probeFailed':
      return ofStatus(failure.status);
    case 'unreadableFacts':
      return {kind: 'unknown'};
    case 'noResultBlock':
      return {kind: 'channelClosed'};
    default:
      return ofChannel(failure.failure);
  }
}

/**
 * The failure to take a lease on the connection server's helper: a cancel, or a helper that could not be reached or
 * started, which has no reason of its own for the window; the caller logs the cause.
 */
export function ofAcquire(failure: AcquireFailure): FailureDetail {
  return failure === 'cancelled' ? {kind: 'cancelled'} : {kind: 'unknown'};
}

/** The failure of the extension's own connect wait, in either mode: its reason is the extension's own text. */
export const CONNECT_WAIT_TIMEOUT: FailureDetail = {
  kind: 'timeout',
  reason: {id: 'sshTimedOut'},
};

/**
 * The failure of a login that asked a question the extension does not recognise, which nobody answered before the connect
 * wait ended: the dialog names the host and gives no reason, and the log says why.
 */
export const UNANSWERED_QUESTION: FailureDetail = {
  kind: 'unknown',
  logDetail:
    'a question the extension does not recognise was left unanswered until the connect wait ended',
};

/**
 * The failure of a shared connection's login, with the hints the login classification gave. An `ssh` that could not
 * be started is `prerequisiteMissing` when the client vanished after it was found, else unknown; the other cases of the
 * connection are a refused helper, a timeout, a cancel, and a channel that closed.
 */
export function ofConnection(failure: ConnectionFailure): FailureDetail & {
  hints?: readonly FailureHint[];
  sshExitStatus?: number | null;
} {
  switch (failure.kind) {
    case 'loginFailed':
      return {
        kind: failure.failure,
        ...(failure.reason === undefined
          ? failure.failure === 'timeout'
            ? CONNECT_WAIT_TIMEOUT
            : {}
          : {reason: failure.reason}),
        hints: failure.hints,
        ...(failure.exitStatus === undefined
          ? {}
          : {sshExitStatus: failure.exitStatus}),
        ...(failure.detail === undefined || failure.detail === ''
          ? {}
          : {logDetail: failure.detail}),
      };
    case 'spawnFailed':
      return failure.cause === 'clientVanished'
        ? logged('prerequisiteMissing', failure.detail)
        : logged('unknown', failure.detail);
    case 'helperRefused':
      return logged('unknown', failure.reason);
    case 'timeout':
      return CONNECT_WAIT_TIMEOUT;
    case 'cancelled':
      return {kind: 'cancelled'};
    default:
      return {kind: 'channelClosed'};
  }
}

/** What is wrong with the user's download address template, in words of ours. */
function templateReason(problem: TemplateProblem): FailureReason {
  if (problem.kind === 'unknownPlaceholder' || problem.kind === 'noValue') {
    return {
      id: 'templateUnknownPlaceholder',
      values: [`\${${problem.name}}`],
    };
  }
  return {id: 'templateNotHttp', values: []};
}

/** The failure of the install plan, which is made before the host is asked anything. */
export function ofPlan(failure: PlanFailure): FailureDetail {
  switch (failure.kind) {
    case 'noSource':
      return {kind: 'noServerSource'};
    case 'invalidOverride':
      return logged(
        'invalidServerTemplate',
        JSON.stringify(failure.problem),
        templateReason(failure.problem),
      );
    default:
      return logged('invalidSetting', failure.reason);
  }
}

/** Where a server download went, for the failure that names the host's architecture. */
export interface DownloadContext {
  /** The step of the archive's resolution; a download from the user's own template is never a missing build. */
  step: 'override' | 'productTemplate' | 'builtInTable' | undefined;
  /** The architecture token of the host. */
  architecture: string;
  address: string;
}

/**
 * The failure of the server transfer. A host-side download of the server archive that ended on a 404 from a built-in
 * source says the variant has no build for the host's architecture; the user's own template, and every other status,
 * is a failed download.
 */
export function ofTransfer(
  failure: TransferFailure,
  context?: DownloadContext,
): FailureDetail {
  switch (failure.kind) {
    case 'serverDownload':
      if (
        failure.status === 404 &&
        context?.step !== undefined &&
        context.step !== 'override'
      ) {
        return logged(
          'unsupportedPlatform',
          `no server build for ${context.architecture} at ${context.address}`,
          {id: 'S146'},
        );
      }
      return logged(
        'serverDownload',
        failure.cause,
        failure.cause === 'noDownloader' ? NO_DOWNLOADER : DOWNLOAD_FAILED,
      );
    case 'localDownload':
      return logged('serverDownload', failure.detail, {
        id: 'S071',
        values: [localDownloadValue(failure)],
      });
    case 'downloadTimeout':
      return logged('serverDownload', failure.reason, DOWNLOAD_FAILED);
    case 'verification':
      return logged('serverDownload', failure.mismatch, DOWNLOAD_FAILED);
    case 'unpack':
      return logged('serverInstall', unpackDetailOf(failure), INSTALL_FAILED);
    case 'copy':
      return ofChannel(failure.failure);
    case 'copyStalled':
      return logged('unknown', 'the copy to the host stalled');
    case 'copyToolMissing':
      return logged('unknown', 'scp could not be started', {
        id: 'scpInstallationNotFound',
      });
    case 'cancelled':
      return {kind: 'cancelled'};
    case 'hostLibraryMissing':
      return logged(
        'prerequisiteMissing',
        failure.detail,
        PREREQUISITES_MISSING,
      );
    case 'retriesExhausted':
      return ofExhausted(failure);
    case 'scriptFailed':
      return ofStatus(failure.status, failure.writeFailure);
    case 'noResultBlock':
      return {kind: 'channelClosed'};
    case 'localBootstrap':
      return ofLocalBootstrap(failure);
    default:
      return ofChannel(failure.failure);
  }
}

/** A manual bootstrap that could not start: the archive's path, the file system's own text, or the Windows refusal. */
function ofLocalBootstrap(
  failure: Extract<TransferFailure, {kind: 'localBootstrap'}>,
): FailureDetail {
  switch (failure.cause) {
    case 'missing':
      return logged('localBootstrap', `no archive at ${failure.path}`, {
        id: 'S069',
        values: [failure.path],
      });
    case 'unreadable':
      return logged('localBootstrap', failure.detail, {text: failure.detail});
    default:
      return {kind: 'localBootstrap', reason: {id: 'S161'}};
  }
}

/**
 * The failure of the CLI's `serve`, after the window resolved: a download the CLI could not make, a server template it
 * could not use for its own release, or another fault of the install or the start. The CLI's words go to the log.
 */
export function ofCliServe(
  error: CliServeError,
  errorLine: string | undefined,
): FailureDetail {
  const logDetail = [errorLine, JSON.stringify(error)]
    .filter(part => part !== undefined)
    .join(' ');
  switch (error.kind) {
    case 'download':
      return logged('serverDownload', logDetail, DOWNLOAD_FAILED);
    case 'template':
    case 'commitMismatch':
      return logged('invalidServerTemplate', logDetail);
    default:
      return logged('serverInstall', logDetail, INSTALL_FAILED);
  }
}

/**
 * The reason a failed start gives: the server's own cause when it named one, else, when `useExecServer` is off, that it
 * failed to start. With it on and no cause, the dialog names only the host.
 */
export function startReason(
  failure: Extract<StartFailure, {kind: 'serverStart'}>,
  useExecServer: boolean,
): FailureReason | undefined {
  if (failure.cause === 'cveTerminated') {
    return {id: 'S136', values: []};
  }
  return failure.cause === 'noFreePort' || !useExecServer
    ? {id: 'S135', values: []}
    : undefined;
}

/** The refusal of an exec server when `remote.SSH.useExecServer` is off. */
export const EXEC_SERVER_SETTING_OFF: FailureDetail = {
  kind: 'execServerUnavailable',
  reason: {
    text: 'The exec server is off: the setting remote.SSH.useExecServer is false.',
  },
};

/** The refusal of an exec server for a host that has no command-line program build. */
export const EXEC_SERVER_NO_CLI: FailureDetail = {
  kind: 'execServerUnavailable',
  reason: {
    text: 'The exec server is not available for this host: there is no command-line program for its platform.',
  },
};

/** The refusal of an exec server while the manual bootstrap is on, which turns the exec server off. */
export const EXEC_SERVER_MANUAL_BOOTSTRAP: FailureDetail = {
  kind: 'execServerUnavailable',
  reason: {
    text: 'The exec server is off: the setting remote.SSH.localServerDownload is manual-bootstrap.',
  },
};

/**
 * The refusal of an exec server for a window whose server was installed directly: for the manual bootstrap, for the
 * setting off, or else for the host's platform.
 */
export function directInstallRefusal(options: {
  useExecServer: boolean;
  manualBootstrap: boolean;
}): FailureDetail {
  if (options.manualBootstrap) {
    return EXEC_SERVER_MANUAL_BOOTSTRAP;
  }
  return options.useExecServer ? EXEC_SERVER_NO_CLI : EXEC_SERVER_SETTING_OFF;
}

/** The refusal of an exec server while the window's connection to the host is lost. */
export const EXEC_SERVER_LOST: FailureDetail = {
  kind: 'execServerUnavailable',
  reason: {
    text: 'The exec server is not available: the connection to the host was lost.',
  },
};

/** The refusal of an exec server whose command-line program could not be set up on the host; `cause` is for the log. */
export function execServerNotSetUp(cause: string): FailureDetail {
  return {
    kind: 'execServerUnavailable',
    reason: {
      text: 'The exec server could not be set up on the host: its command-line program did not start.',
    },
    logDetail: cause,
  };
}

/** The failure of the server start. */
export function ofStart(
  failure: StartFailure,
  settings: {useExecServer: boolean},
): FailureDetail {
  switch (failure.kind) {
    case 'invalidPortRange':
      return {kind: 'invalidSetting'};
    case 'serverStart': {
      const reason = startReason(failure, settings.useExecServer);
      return reason === undefined
        ? {kind: 'serverStart'}
        : {kind: 'serverStart', reason};
    }
    case 'unreadableServerFacts':
      return {kind: 'serverStart'};
    case 'prerequisitesMissing':
      return logged(
        'prerequisiteMissing',
        failure.detail,
        PREREQUISITES_MISSING,
      );
    case 'retriesExhausted':
      return ofExhausted(failure);
    case 'scriptFailed':
      return ofStatus(failure.status, failure.writeFailure);
    case 'noResultBlock':
      return {kind: 'channelClosed'};
    default:
      return ofChannel(failure.failure);
  }
}

/**
 * Whether a kind may go away by itself during a reconnection (`true`), or needs the user to do something first
 * (`false`): a refused or failed login, a cancel, a host key that changed or was rejected, a declined licence, a
 * setting, source or host that cannot do, and the waits that already ran out. Every kind has its row.
 */
export const KIND_MAY_RECOVER: Readonly<Record<FailedKind, boolean>> = {
  unreachable: true,
  timeout: true,
  authentication: false,
  hostKeyChanged: false,
  hostKeyRejected: false,
  forwardingDisabled: true,
  channelClosed: true,
  brokenPipe: true,
  unknown: true,
  unsupportedPlatform: false,
  prerequisiteMissing: false,
  noServerSource: false,
  invalidServerTemplate: false,
  licenceDeclined: false,
  serverDownload: true,
  serverInstall: true,
  serverStart: true,
  invalidSetting: false,
  configFileUnparsable: false,
  preconnectFailed: false,
  lockTimeout: false,
  retriesExhausted: false,
  execServerUnavailable: false,
  localBootstrap: false,
  cancelled: false,
};

/**
 * Whether the reconnection limit stops this attempt. The limit counts reconnections: the attempt number minus one.
 * It stops only attempts after the first, and a setting that is not a number is no limit; a negative number acts as 0.
 */
export function reconnectionLimitReached(
  attempt: number,
  maximumReconnectionAttempts: unknown,
): boolean {
  return (
    attempt >= 2 &&
    typeof maximumReconnectionAttempts === 'number' &&
    attempt - 1 >= Math.max(0, maximumReconnectionAttempts)
  );
}

/** What the connect knows around a failure. */
export interface FailureContext {
  attempt: number;
  isReconnection: boolean;
  /** The value of `remote.SSH.maxReconnectionAttempts`, as the user wrote it. */
  maximumReconnectionAttempts: unknown;
  userAlreadyNotified: boolean;
  hints: readonly FailureHint[];
  diagnostics: readonly string[];
}

/**
 * The failure the window gets. It is retryable only for a reconnection, only for a kind that may go away by itself,
 * and only while the reconnection limit has not been reached.
 */
export function failedWith(
  detail: FailureDetail,
  context: FailureContext,
): Failed {
  return {
    kind: detail.kind,
    ...(detail.reason === undefined ? {} : {reason: detail.reason}),
    retryable:
      context.isReconnection &&
      KIND_MAY_RECOVER[detail.kind] &&
      !reconnectionLimitReached(
        context.attempt,
        context.maximumReconnectionAttempts,
      ),
    silent: detail.kind === 'configFileUnparsable',
    userAlreadyNotified: context.userAlreadyNotified,
    hints: context.hints,
    diagnostics: context.diagnostics,
  };
}

/** The failure of a first `serve` whose download of the server made no progress for `seconds`. */
export function ofCliDownloadStalled(seconds: number): FailureDetail {
  return logged(
    'serverDownload',
    `the CLI's download of the server made no progress for ${String(seconds)} s`,
    DOWNLOAD_FAILED,
  );
}
