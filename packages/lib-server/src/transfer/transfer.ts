/**
 * @fileoverview The archive transfer (V4): gets the server archive onto the host and unpacked into its install
 * folder, by a download on the host, a download on the client followed by a delivery, or both, in the order the plan
 * gives.
 */

import path from 'node:path';
import {
  type ChannelFailure,
  type CopyOutcome,
  type HostChannel,
  hostPathOf,
  posixQuote,
  powershellQuote,
} from 'lib-host';
import type {Logger} from 'lib-log';
import {type RedirectRule, redirectAllows} from 'lib-product';
import type {Plan} from '../install/plan.ts';
import {runStep, type StepRun} from '../lifecycle/run-step.ts';
import {releaseSessionLock, sessionLockPath} from '../locks/session-lock.ts';
import {
  exhaustedFailure,
  type HostLockLoop,
  type RetriesExhausted,
  prerequisiteDetail,
  scriptFailure,
  type WriteFailure,
} from '../lifecycle/runtime.ts';
import type {Verification} from '../policy/record.ts';
import type {ScriptParameters} from '../scripts/bootstrap.ts';
import type {StepwiseAction} from '../scripts/steps.ts';
import {
  parseProgressLine,
  type ProgressStep,
} from '../scripts/progress-line.ts';
import type {ResultBlock, ScriptStatus} from '../scripts/result-block.ts';
import type {
  ClientFilePort,
  CredentialsPort,
  DownloadBounds,
  DownloadPort,
  DownloadResult,
  RelayOutcome,
  RelaySink,
} from './ports.ts';
import {authorizationOf, parseNetrc} from './netrc.ts';
import {verifyArchive} from './verify.ts';

/** The plan of an install that needs an archive. */
export type DownloadPlan = Extract<Plan, {kind: 'download'}>;

/** A stage of the transfer, for the caller to show. */
export type TransferPhase =
  | {kind: 'downloading'}
  | {kind: 'downloadingLocally'}
  | {kind: 'copying'}
  | {kind: 'installing'}
  | {kind: 'progress'; step: ProgressStep; percent: number};

/**
 * How long the deletion of a copied archive may take after a failure, in milliseconds. The deletion runs after a
 * cancellation too, so a stalled connection must not hold the result back.
 */
export const DISCARD_DEADLINE_MILLISECONDS = 5000;

/** Where a downloaded archive lives: a temporary file, or the cache that later connects reuse. */
export type ArchiveCache =
  | {kind: 'none'}
  | {
      /** The full path of the archive in the cache; the folder is the caller's. */
      kind: 'kept';
      archivePath: string;
      /** Where the SHA-256 of each archive that was verified when it was kept is recorded, apart from the cache. */
      hashes: KeptArchiveHashes;
    };

/** The SHA-256 of each kept archive as it was when it passed the checks of its download. */
export interface KeptArchiveHashes {
  /** The recorded SHA-256 of the archive at `archivePath`, or none. */
  read(archivePath: string): string | undefined;
  /** Records `sha256` for `archivePath`, in place of an earlier one. */
  record(archivePath: string, sha256: string): Promise<void>;
}

/** What one transfer is asked to do. */
export interface TransferInput {
  plan: DownloadPlan;
  /** The install step the archive goes to; the server's by default, the CLI's for the CLI. */
  step?: 'install' | 'installCli';
  /** The script parameters of the install; the plan's address and the archive's place are filled in here. */
  parameters: ScriptParameters;
  /** The client's temporary folder, where an archive that is not kept lives until the transfer ends. */
  clientFolder: string;
  cache: ArchiveCache;
  /** The limits of a download on the client, from the policy. */
  downloadBounds: DownloadBounds;
  /** How long the copy to the host may go without growing before it is ended; none means no bound. */
  copyStallMilliseconds?: number;
  /**
   * Makes the names of the transfer's files differ from those of every other transfer, in this window and in the
   * others, as the process id and a counter do; the epoch alone is shared by two starts in one millisecond.
   */
  temporaryToken: string;
  /** The checks of a downloaded archive, in order; the first whose facts the response gave decides. */
  verification: readonly Verification[];
  /** The host's temporary folder, where a copied archive lands. */
  hostFolder: string;
  /**
   * The user's own server archive on the client, for a manual bootstrap: staged in `clientFolder` and copied to the
   * host instead of any download, and put into the install folder by the install itself.
   */
  bootstrapArchive?: string;
  cancellation: AbortSignal;
  /** The most the deletion of a copied archive may wait, after which the leftover is logged; see the default above. */
  discardDeadlineMilliseconds: number;
}

/** What the transfer needs from its surroundings. */
export interface TransferDependencies {
  channel: HostChannel;
  download: DownloadPort;
  credentials: CredentialsPort;
  files: ClientFilePort;
  lockLoop: HostLockLoop;
  logger: Logger;
  onPhase: (phase: TransferPhase) => void;
  /** Whether the program an archive is copied to the host with can be started; none means it always can. */
  copyAvailable?: () => Promise<boolean>;
  /**
   * Whether the channel's shell lives as long as the connection's session, so that a `flock` install lock lasts the
   * session: an install that has to install then has the shell hold the host lock.
   */
  sessionLock?: boolean;
}

/** The log text of an unpack failure: the step, the tool's exit and the free space, then the tool's own text. */
export function unpackDetailOf(
  failure: Extract<TransferFailure, {kind: 'unpack'}>,
): string {
  if (failure.missing !== undefined) {
    return `unpack (missing ${failure.missing})`;
  }
  if (failure.step === undefined) {
    return 'unpack';
  }
  const held = [failure.step];
  if (failure.status !== undefined) {
    held.push(`exit ${String(failure.status)}`);
  }
  if (failure.freeKilobytes !== undefined) {
    held.push(`${String(failure.freeKilobytes)} KiB free`);
  }
  const head = `unpack (${held.join(', ')})`;
  return failure.error === undefined ? head : `${head}: ${failure.error}`;
}

/** Why the server is not installed. */
export type TransferFailure =
  | {
      kind: 'serverDownload';
      cause: 'downloadFailed' | 'noDownloader' | 'tooLarge' | 'redirectHost';
      /** The HTTP status the host's downloader ended on, when it reported one the connect uses: 404. */
      status?: number;
    }
  | {
      kind: 'localDownload';
      /** What failed: the request on the network, an HTTP error status, or the client's file for the archive. */
      cause: 'network' | 'httpStatus' | 'unauthorized' | 'clientFile';
      detail: string;
      status?: number;
    }
  | {kind: 'downloadTimeout'; reason: 'deadline' | 'stalled'}
  /** The host lacks a library the server needs: the host's own text names it and the command that installs it. */
  | {kind: 'hostLibraryMissing'; detail: string}
  | {kind: 'verification'; mismatch: 'checksum' | 'length'}
  | {
      kind: 'unpack';
      /** The program the unpack needs that the host lacks. */
      missing?: string;
      /** The step of the unpack that failed, as the script named it. */
      step?: string;
      /** The exit status of the tool that failed, when it gave one. */
      status?: number;
      /** The KiB the file system of the install folder held free at the failure. */
      freeKilobytes?: number;
      /** The text the failing tool wrote, at most its last 400 bytes. */
      error?: string;
    }
  /** A manual bootstrap's archive is not at its path, or could not be staged; `detail` is the file system's text. */
  | {kind: 'localBootstrap'; cause: 'missing'; path: string}
  | {kind: 'localBootstrap'; cause: 'unreadable'; detail: string}
  /** A manual bootstrap was asked for a Windows host, which it does not serve. */
  | {kind: 'localBootstrap'; cause: 'windowsHost'}
  | {kind: 'copy'; failure: ChannelFailure}
  | {kind: 'copyToolMissing'}
  | {kind: 'copyStalled'}
  | {kind: 'cancelled'}
  | {kind: 'retriesExhausted'; attempts: number; lockPath?: string}
  | {
      kind: 'scriptFailed';
      status: ScriptStatus;
      writeFailure?: WriteFailure;
    }
  | {kind: 'noResultBlock'}
  | {kind: 'channelFailed'; failure: ChannelFailure};

/** The outcome of a transfer. */
export type TransferOutcome =
  | {
      kind: 'transferred';
      installFolder: string;
      /** Set when the step found the server installed by another under the same lock, and unpacked nothing. */
      installedByAnother?: true;
      /** Set when the archive was an entry of the client's cache that an earlier connect left, not a download of this one. */
      fromCache?: true;
    }
  | {kind: 'failed'; failure: TransferFailure};

/** Where the archive is downloaded. */
type Source = 'host' | 'client';

/** Where the archive is, whether the install deletes it, and whether it goes into the install folder first. */
interface Delivery {
  archivePath: string;
  removeArchive: boolean;
  archiveIntoInstall?: boolean;
  archiveSha256?: string;
}

function failed(failure: TransferFailure): TransferOutcome {
  return {kind: 'failed', failure};
}

/** A channel failure as a transfer failure: a cancellation stays a cancellation. */
function channelFailure(failure: ChannelFailure): TransferFailure {
  return failure.kind === 'cancelled'
    ? {kind: 'cancelled'}
    : {kind: 'channelFailed', failure};
}

/**
 * Whether the step unpacked the server itself: a tree install says so in `treeInstalled`, and a plain install times
 * its unpack only when it ran one.
 */
function unpackedHere(block: ResultBlock): boolean {
  const treeInstalled = block.serverFacts.treeInstalled;
  return treeInstalled === undefined
    ? block.timings.install !== undefined
    : treeInstalled === 'yes';
}

/** The transfer outcome of a finished install step. */
function outcomeOf(
  stepRun: StepRun | RetriesExhausted,
  plan: DownloadPlan,
): TransferOutcome {
  if (stepRun.kind === 'retriesExhausted') {
    return failed(exhaustedFailure(stepRun));
  }
  if (stepRun.kind === 'channelFailed') {
    return failed(channelFailure(stepRun.failure));
  }
  if (stepRun.kind === 'noResultBlock') {
    return failed({kind: 'noResultBlock'});
  }
  const {block} = stepRun;
  switch (block.status) {
    case 'Ok':
      return {
        kind: 'transferred',
        installFolder: block.serverFacts.installDir ?? plan.installFolder,
        ...(unpackedHere(block) ? {} : {installedByAnother: true as const}),
      };
    case 'ServerDownloadFailed': {
      const status = Number(block.serverFacts.downloadStatus);
      return failed({
        kind: 'serverDownload',
        cause: 'downloadFailed',
        ...(Number.isInteger(status) ? {status} : {}),
      });
    }
    case 'NoDownloaderAvailable':
      return failed({kind: 'serverDownload', cause: 'noDownloader'});
    case 'UnpackFailed': {
      const {unpackStep, unpackStatus, unpackFree, unpackError} =
        block.installFacts;
      const status = Number(unpackStatus);
      const freeKilobytes = Number(unpackFree);
      return failed({
        kind: 'unpack',
        ...(unpackStep === undefined ? {} : {step: unpackStep}),
        ...(Number.isInteger(status) ? {status} : {}),
        ...(Number.isInteger(freeKilobytes) ? {freeKilobytes} : {}),
        ...(unpackError === undefined ? {} : {error: unpackError}),
      });
    }
    case 'LinuxPrereqs':
      return failed({
        kind: 'hostLibraryMissing',
        detail: prerequisiteDetail(block.serverFacts),
      });
    case 'CommandMissing': {
      // The program `tar` or `gzip` the unpack needs, which the script found missing before it unpacked.
      const {missing} = block.installFacts;
      return failed({
        kind: 'unpack',
        ...(missing === undefined ? {} : {missing}),
      });
    }
    default:
      return failed(scriptFailure(block));
  }
}

/**
 * Whether the other source is tried after this failure. A host that cannot download or cannot unpack what it got
 * falls back to the client; a client that cannot download falls back to the host.
 */
function fallsBack(source: Source, outcome: TransferOutcome): boolean {
  if (outcome.kind !== 'failed') {
    return false;
  }
  const {kind} = outcome.failure;
  return source === 'host'
    ? kind === 'serverDownload' || kind === 'unpack'
    : kind === 'localDownload' ||
        kind === 'verification' ||
        kind === 'downloadTimeout';
}

/**
 * Whether the install script may have left a copied archive on the host: it removes the archive on every status it
 * reports, so only the endings it never reported are left.
 */
function leftArchive(outcome: TransferOutcome): boolean {
  return (
    outcome.kind === 'failed' &&
    (outcome.failure.kind === 'cancelled' ||
      outcome.failure.kind === 'channelFailed' ||
      outcome.failure.kind === 'noResultBlock' ||
      outcome.failure.kind === 'retriesExhausted')
  );
}

/**
 * Deletes a copied archive through the channel, as far as the host can still be reached. It runs even when the
 * transfer was cancelled, so it has a deadline of its own; an archive it could not delete is logged.
 */
async function discardCopy(
  input: TransferInput,
  dependencies: TransferDependencies,
  remotePath: string,
): Promise<void> {
  const stepRun = await runStep(
    dependencies.channel,
    {installMode: 'singleScript', step: 'discard'},
    {...input.parameters, archivePath: remotePath, removeArchive: true},
    {
      cancellation: AbortSignal.timeout(input.discardDeadlineMilliseconds),
    },
  );
  if (stepRun.kind !== 'result' || stepRun.block.status !== 'Ok') {
    dependencies.logger.warn(`copied archive left at ${remotePath}`);
  }
}

/** Logs that the host rewrote the identity of the server it unpacked, when the install's block says it did. */
function logIdentityRewrite(
  stepRun: StepRun | RetriesExhausted,
  parameters: ScriptParameters,
  logger: Logger,
): void {
  if (stepRun.kind !== 'result') {
    return;
  }
  const {identityFrom, identityTo} = stepRun.block.serverFacts;
  if (identityFrom === undefined) {
    return;
  }
  const source =
    parameters.archivePath === ''
      ? parameters.archiveUrl
      : parameters.archivePath;
  logger.info(
    `The server from ${source} was built for commit ${identityFrom}; its identity now reads ${identityTo ?? ''}. Whether the two builds work together beyond the handshake is your risk.`,
  );
}

/** Runs the install step with the archive where `delivery` says, and reads how it ended. */
async function install(
  input: TransferInput,
  dependencies: TransferDependencies,
  delivery: Delivery,
): Promise<TransferOutcome> {
  const parameters: ScriptParameters = {
    ...input.parameters,
    archiveUrl: input.plan.address,
    ...delivery,
  };
  const lockPath =
    dependencies.sessionLock === true
      ? await sessionLockPath(
          dependencies.channel,
          parameters,
          input.cancellation,
        )
      : undefined;
  const stepRun = await dependencies.lockLoop(
    () =>
      runStep(
        dependencies.channel,
        {installMode: 'singleScript', step: input.step ?? 'install'},
        parameters,
        {
          cancellation: input.cancellation,
          onLine: line => {
            const progress = parseProgressLine(line);
            if (progress !== undefined) {
              dependencies.onPhase({kind: 'progress', ...progress});
            }
          },
          ...(lockPath === undefined
            ? {}
            : {sessionLock: {path: lockPath, action: 'open'}}),
        },
      ),
    input.cancellation,
  );
  logIdentityRewrite(stepRun, parameters, dependencies.logger);
  const outcome = outcomeOf(stepRun, input.plan);
  // The session keeps the lock only when the script took it: an install that failed, was cancelled or found the
  // server installed takes none, and what the shell made for it goes.
  const held =
    stepRun.kind === 'result' && stepRun.block.serverFacts.lockHeld === 'yes';
  if (lockPath !== undefined && !(outcome.kind === 'transferred' && held)) {
    await releaseSessionLock(dependencies.channel, lockPath);
  }
  return outcome;
}

/** Runs the install step without an archive of its own: for an install the host already has, the step answers at once. */
export function installPlaced(
  input: TransferInput,
  dependencies: TransferDependencies,
): Promise<TransferOutcome> {
  return install(input, dependencies, {archivePath: '', removeArchive: false});
}

/**
 * The host downloads the archive itself, then unpacks it in the same run: the install stage begins with the first
 * unpack progress line, which is when the window says so.
 */
function viaHost(
  input: TransferInput,
  dependencies: TransferDependencies,
): Promise<TransferOutcome> {
  dependencies.onPhase({kind: 'downloading'});
  let installing = false;
  return install(
    input,
    {
      ...dependencies,
      onPhase: phase => {
        if (
          !installing &&
          phase.kind === 'progress' &&
          phase.step === 'unpack'
        ) {
          installing = true;
          dependencies.onPhase({kind: 'installing'});
        }
        dependencies.onPhase(phase);
      },
    },
    {archivePath: '', removeArchive: false},
  );
}

/** What tells this transfer's files from every other transfer's: the start time and the caller's token. */
function uniqueSuffix(input: TransferInput): string {
  return `${String(input.parameters.epochMilliseconds)}-${input.temporaryToken}`;
}

/** The archive file name, which both the client and the host use. */
function archiveName(input: TransferInput): string {
  return `server-${input.parameters.commit}-${uniqueSuffix(input)}.${input.parameters.archiveFormat}`;
}

/**
 * Puts the downloaded archive in reach of the host, where the host reads the client's file in place or after a copy
 * to its temporary folder, and installs from it.
 */
async function deliver(
  input: TransferInput,
  dependencies: TransferDependencies,
  localFile: string,
): Promise<TransferOutcome> {
  const intoInstall = input.bootstrapArchive !== undefined;
  const direct = await hostPathOf(dependencies.channel, localFile);
  if (direct !== undefined) {
    dependencies.onPhase({kind: 'installing'});
    return install(input, dependencies, {
      archivePath: direct,
      removeArchive: false,
      archiveIntoInstall: intoInstall,
    });
  }
  if (
    dependencies.copyAvailable !== undefined &&
    !(await dependencies.copyAvailable())
  ) {
    return failed({kind: 'copyToolMissing'});
  }
  dependencies.onPhase({kind: 'copying'});
  const remotePath = `${input.hostFolder}/${archiveName(input)}`;
  const copied = await copyWatched(input, dependencies, localFile, remotePath);
  if (copied.kind === 'stalled') {
    await discardCopy(input, dependencies, remotePath);
    return failed({kind: 'copyStalled'});
  }
  if (copied.kind === 'failed') {
    await discardCopy(input, dependencies, remotePath);
    return failed(
      copied.failure.kind === 'cancelled'
        ? {kind: 'cancelled'}
        : {kind: 'copy', failure: copied.failure},
    );
  }
  dependencies.onPhase({kind: 'installing'});
  const outcome = await install(input, dependencies, {
    archivePath: remotePath,
    removeArchive: true,
    archiveIntoInstall: intoInstall,
    ...(input.parameters.treeOnly === true
      ? {archiveSha256: await dependencies.files.sha256(localFile)}
      : {}),
  });
  if (leftArchive(outcome)) {
    await discardCopy(input, dependencies, remotePath);
  }
  return outcome;
}

/** How often the growth of a copied file is looked at, at the most; a shorter stall bound is looked at three times. */
const COPY_PROBE_MILLISECONDS = 5000;

/** The size in bytes of the file at `remotePath`, or none when the host does not say. */
async function sizeOnHost(
  channel: HostChannel,
  remotePath: string,
  cancellation: AbortSignal,
): Promise<number | undefined> {
  const windows = channel.platformHint() === 'windows';
  let size: number | undefined;
  const outcome = await channel.runScript(
    {
      script: windows
        ? `(Get-Item -LiteralPath ${powershellQuote(remotePath)}).Length`
        : `wc -c < ${posixQuote(remotePath)}`,
      interpreter: windows ? 'powershell' : 'posixShell',
      environment: {},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => {
      const parsed = Number(line.trim());
      if (line.trim() !== '' && Number.isInteger(parsed)) {
        size = parsed;
      }
    },
  );
  return outcome.kind === 'exited' ? size : undefined;
}

/**
 * Copies the archive to the host. With a stall bound, the file the copy writes is looked at while it runs: when it has
 * not grown for the bound, the copy is cancelled and the result is `stalled`. A probe that fails counts as no growth.
 */
async function copyWatched(
  input: TransferInput,
  dependencies: TransferDependencies,
  localFile: string,
  remotePath: string,
): Promise<CopyOutcome | {kind: 'stalled'}> {
  const bound = input.copyStallMilliseconds;
  if (bound === undefined) {
    return dependencies.channel.copyToHost({
      localFile,
      remotePath,
      cancellation: input.cancellation,
    });
  }
  const stopped = new AbortController();
  const ended = new AbortController();
  const state = {stalled: false, inputs: 0, grew: Date.now()};
  function isEnded(): boolean {
    return ended.signal.aborted;
  }
  const copy = dependencies.channel.copyToHost({
    localFile,
    remotePath,
    cancellation: AbortSignal.any([input.cancellation, stopped.signal]),
    onInput: open => {
      if (open) {
        state.inputs += 1;
      } else {
        state.inputs = Math.max(0, state.inputs - 1);
        state.grew = Date.now();
      }
    },
  });
  const watching = (async () => {
    const interval = Math.min(COPY_PROBE_MILLISECONDS, bound / 3);
    let largest = -1;
    while (!isEnded()) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, interval);
        ended.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          {once: true},
        );
      });
      if (isEnded()) {
        return;
      }
      if (state.inputs > 0) {
        state.grew = Date.now();
        continue;
      }
      const size = await sizeOnHost(
        dependencies.channel,
        remotePath,
        AbortSignal.any([ended.signal, AbortSignal.timeout(interval)]),
      ).catch(() => undefined);
      if (size !== undefined && size > largest) {
        largest = size;
        state.grew = Date.now();
      } else if (Date.now() - state.grew >= bound) {
        state.stalled = true;
        stopped.abort();
        return;
      }
    }
  })();
  const outcome = await copy;
  ended.abort();
  await watching;
  return state.stalled && outcome.kind === 'failed'
    ? {kind: 'stalled'}
    : outcome;
}

/** Whether the kept archive is the file whose SHA-256 was recorded when its download passed the checks. */
async function keptArchiveIsAsVerified(
  cache: Extract<ArchiveCache, {kind: 'kept'}>,
  files: ClientFilePort,
): Promise<boolean> {
  const recorded = cache.hashes.read(cache.archivePath);
  return (
    recorded !== undefined &&
    (await files.sha256(cache.archivePath)) === recorded
  );
}

/** Why the downloaded archive was not kept, or nothing when the rename made it the cache entry. */
async function keep(
  files: ClientFilePort,
  source: string,
  destination: string,
): Promise<TransferOutcome | undefined> {
  const renamed = await files.rename(source, destination);
  if (renamed.kind === 'renamed' || (await files.exists(destination))) {
    // Another window that renamed first left a complete entry, which is as good.
    return undefined;
  }
  return failed({
    kind: 'localDownload',
    cause: 'clientFile',
    detail: renamed.detail,
  });
}

/** Deletes a client file. A file that cannot be deleted now is left to the temporary folder's own clean-up. */
async function removeQuietly(
  files: ClientFilePort,
  file: string,
): Promise<void> {
  try {
    await files.remove(file);
  } catch {
    // The failure to delete must not replace the outcome of the transfer.
  }
}

/** The failure of a download the port reported as failed. */
function downloadFailure(
  failure: Extract<DownloadResult, {kind: 'failed'}>,
): TransferOutcome {
  if (failure.cause === 'tooLarge') {
    return failed({kind: 'serverDownload', cause: 'tooLarge'});
  }
  if (failure.cause === 'deadline' || failure.cause === 'stalled') {
    return failed({kind: 'downloadTimeout', reason: failure.cause});
  }
  return failed({
    kind: 'localDownload',
    cause:
      failure.cause === 'httpStatus' ||
      failure.cause === 'unauthorized' ||
      failure.cause === 'clientFile'
        ? failure.cause
        : 'network',
    detail: failure.detail,
    ...(failure.status === undefined ? {} : {status: failure.status}),
  });
}

/**
 * The port's answer, or the failure `deadline` when the time runs out first, even if the port never answers. A
 * cancellation of the caller is a cancellation.
 */
function answerWithin(
  answer: Promise<DownloadResult>,
  limit: AbortSignal,
  cancellation: AbortSignal,
): Promise<DownloadResult> {
  return new Promise((resolve, reject) => {
    function settle(): void {
      resolve(
        cancellation.aborted
          ? {kind: 'cancelled'}
          : {kind: 'failed', detail: '', cause: 'deadline'},
      );
    }
    if (limit.aborted) {
      settle();
    } else {
      limit.addEventListener('abort', settle, {once: true});
    }
    answer.then(resolve, reject);
  });
}

/** How strong a scheme is: https above http, and any other scheme is no download at all. */
function schemeStrength(address: URL): number {
  if (address.protocol === 'https:') {
    return 2;
  }
  return address.protocol === 'http:' ? 1 : 0;
}

/** Whether a final address is on a host the plan's redirect rule allows, and not reached over a weaker scheme than the source's. */
function isAllowedFinalHost(plan: DownloadPlan, finalAddress: string): boolean {
  if (!URL.canParse(finalAddress) || !URL.canParse(plan.address)) {
    return false;
  }
  const source = new URL(plan.address);
  const final = new URL(finalAddress);
  return (
    schemeStrength(final) >= Math.max(schemeStrength(source), 1) &&
    redirectAllows(plan.redirect, final.hostname)
  );
}

/** An address for the log: its origin and path, never the query, the fragment or a user name, which may hold a token. */
export function addressForLog(address: string): string {
  if (!URL.canParse(address)) {
    return '(not an address)';
  }
  const parsed = new URL(address);
  return `${parsed.origin}${parsed.pathname}`;
}

/** The `Authorization` value of each address, from the client's netrc; a file that cannot be read gives none, and is logged without its text. */
async function authorizationsOf(
  dependencies: Pick<TransferDependencies, 'credentials' | 'logger'>,
): Promise<(address: string) => string | undefined> {
  const {credentials, logger} = dependencies;
  try {
    return authorizationOf(
      parseNetrc((await credentials.readNetrc()) ?? ''),
      logger,
    );
  } catch (caught) {
    const {code} = caught as NodeJS.ErrnoException;
    logger.warn(
      `the netrc file could not be read (${typeof code === 'string' ? code : 'unknown'})`,
    );
    return () => undefined;
  }
}

/** One archive the client relays instead of downloading it to a file: where it is, and its bounds. */
export interface ArchiveRelay {
  address: string;
  redirect: RedirectRule;
  downloadBounds: DownloadBounds;
  cancellation: AbortSignal;
}

/**
 * Relays the archive of `relay` to `sink`, as the transfer would download it: with the netrc's authorization, the
 * request's bounds and its deadline, and redirects only to the hosts its rule allows. Each share of the body received
 * goes to `onPercent`.
 */
export async function relayArchive(
  relay: ArchiveRelay,
  dependencies: Pick<
    TransferDependencies,
    'download' | 'credentials' | 'logger'
  >,
  sink: RelaySink,
  onPercent: (percent: number) => void,
): Promise<RelayOutcome> {
  const authorizationFor = await authorizationsOf(dependencies);
  return dependencies.download.relay(
    {
      address: relay.address,
      cancellation: AbortSignal.any([
        relay.cancellation,
        AbortSignal.timeout(relay.downloadBounds.deadlineMilliseconds),
      ]),
      redirect: relay.redirect,
      authorizationFor,
      ...relay.downloadBounds,
      onPercent,
    },
    sink,
  );
}

/**
 * Downloads the archive to `destination` and checks it. The failure when it did not work, or nothing when the file is
 * good. The time and the size are bounded, the final host must be one the plan's redirect rule allows, and
 * the final address is logged.
 */
async function fetchVerified(
  input: TransferInput,
  dependencies: TransferDependencies,
  destination: string,
): Promise<TransferOutcome | undefined> {
  const authorizationFor = await authorizationsOf(dependencies);
  const limit = AbortSignal.any([
    input.cancellation,
    AbortSignal.timeout(input.downloadBounds.deadlineMilliseconds),
  ]);
  const downloaded = await answerWithin(
    dependencies.download.download({
      address: input.plan.address,
      destination,
      cancellation: limit,
      redirect: input.plan.redirect,
      authorizationFor,
      ...input.downloadBounds,
      onPercent: percent => {
        dependencies.onPhase({kind: 'progress', step: 'download', percent});
      },
    }),
    limit,
    input.cancellation,
  );
  if (downloaded.kind === 'failed') {
    return downloadFailure(downloaded);
  }
  if (downloaded.kind === 'cancelled') {
    return failed({kind: 'cancelled'});
  }
  dependencies.logger.info(
    `downloaded from ${addressForLog(downloaded.finalAddress)}`,
  );
  if (!isAllowedFinalHost(input.plan, downloaded.finalAddress)) {
    return failed({kind: 'serverDownload', cause: 'redirectHost'});
  }
  if (
    (await dependencies.files.size(destination)) >
    input.downloadBounds.maximumBytes
  ) {
    return failed({kind: 'serverDownload', cause: 'tooLarge'});
  }
  const verdict = await verifyArchive(
    destination,
    downloaded.facts,
    input.verification,
    dependencies.files,
  );
  return verdict === 'verified'
    ? undefined
    : failed({
        kind: 'verification',
        mismatch: verdict === 'checksumMismatch' ? 'checksum' : 'length',
      });
}

/** Whether the host could not unpack the archive it was given. */
function unpackFailed(outcome: TransferOutcome): boolean {
  return outcome.kind === 'failed' && outcome.failure.kind === 'unpack';
}

/**
 * A manual bootstrap: the user's archive at `file` is staged in the client's temporary folder and delivered, with no
 * download on either side; nothing at the path, or a file that cannot be staged, ends the transfer before any copy.
 * Whatever is at the path is staged unchecked, a folder too.
 */
async function viaBootstrap(
  input: TransferInput,
  dependencies: TransferDependencies,
  file: string,
): Promise<TransferOutcome> {
  if (!(await dependencies.files.entryExists(file))) {
    return failed({kind: 'localBootstrap', cause: 'missing', path: file});
  }
  const staged = await dependencies.files.stage(file, input.clientFolder);
  if (staged.kind === 'failed') {
    return failed({
      kind: 'localBootstrap',
      cause: 'unreadable',
      detail: staged.detail,
    });
  }
  return deliver(input, dependencies, staged.archive);
}

/**
 * The client downloads the archive, or finds it in the cache. A download goes to a temporary file, is checked, and
 * then either becomes the cache entry by a rename or is deleted when the transfer ends. An entry that was found and
 * that the host cannot unpack is deleted and downloaded once more, so a bad entry does not fail every later connect.
 */
function viaClient(
  input: TransferInput,
  dependencies: TransferDependencies,
): Promise<TransferOutcome> {
  if (input.bootstrapArchive !== undefined) {
    return viaBootstrap(input, dependencies, input.bootstrapArchive);
  }
  return viaClientTo(input, dependencies, file =>
    deliver(input, dependencies, file),
  );
}

/** What the client's archive is handed to once it is a file on the client: the host's install of it. */
type ArchiveHandler = (localFile: string) => Promise<TransferOutcome>;

/**
 * The client's part of an install: the archive from the cache or from a download, checked, and handed to `deliverFile`.
 * Nothing is tried on the host when it fails.
 */
async function viaClientTo(
  input: TransferInput,
  dependencies: TransferDependencies,
  deliverFile: ArchiveHandler,
): Promise<TransferOutcome> {
  const {cache} = input;
  if (
    cache.kind === 'kept' &&
    (await dependencies.files.exists(cache.archivePath))
  ) {
    if (await keptArchiveIsAsVerified(cache, dependencies.files)) {
      const found = await deliverFile(cache.archivePath);
      if (!unpackFailed(found)) {
        return found.kind === 'transferred'
          ? {...found, fromCache: true}
          : found;
      }
    }
    await removeQuietly(dependencies.files, cache.archivePath);
  }
  dependencies.onPhase({kind: 'downloadingLocally'});
  // The download's name differs from the host copy's: on a host that is the client itself, the two folders can be the
  // same one, and a copy onto its own source would destroy it.
  const temporary =
    cache.kind === 'kept'
      ? `${cache.archivePath}_${uniqueSuffix(input)}`
      : path.join(input.clientFolder, `download-${archiveName(input)}`);
  try {
    const failure = await fetchVerified(input, dependencies, temporary);
    if (failure !== undefined) {
      return failure;
    }
    if (cache.kind === 'none') {
      return await deliverFile(temporary);
    }
    await cache.hashes.record(
      cache.archivePath,
      await dependencies.files.sha256(temporary),
    );
    const notKept = await keep(
      dependencies.files,
      temporary,
      cache.archivePath,
    );
    return notKept ?? (await deliverFile(cache.archivePath));
  } finally {
    await removeQuietly(dependencies.files, temporary);
  }
}

/**
 * Installs the server archive on the host with the single-script install. The plan says where the download runs
 * first and whether the other side is tried after a failure to download; the archive reaches the host by being
 * downloaded there, by the host reading the client's file in place, or by a copy.
 */
export async function transfer(
  input: TransferInput,
  dependencies: TransferDependencies,
): Promise<TransferOutcome> {
  const first: Source = input.plan.where;
  const outcome = await (first === 'host' ? viaHost : viaClient)(
    input,
    dependencies,
  );
  if (!input.plan.clientFallback || !fallsBack(first, outcome)) {
    return outcome;
  }
  return (first === 'host' ? viaClient : viaHost)(input, dependencies);
}

/** The script run of one stepwise step: the step, and what it reads on its standard input. */
async function stepwiseRun(
  input: TransferInput,
  dependencies: TransferDependencies,
  step: StepwiseAction,
  archiveFile?: string,
): Promise<TransferOutcome> {
  const parameters: ScriptParameters = {
    ...input.parameters,
    archiveUrl: input.plan.address,
  };
  const stepRun = await dependencies.lockLoop(
    () =>
      runStep(
        dependencies.channel,
        {installMode: 'stepwise', step},
        parameters,
        {
          cancellation: input.cancellation,
          ...(archiveFile === undefined
            ? {}
            : {input: {kind: 'file', localFile: archiveFile}}),
        },
      ),
    input.cancellation,
  );
  return outcomeOf(stepRun, input.plan);
}

/**
 * Installs the client's archive on the host in separate steps: the staging folder is made, the archive is streamed into
 * the unpack step's standard input, and the unpacked folder is renamed into place; this window unpacked it, so it is never reported as installed by another. The first step that does not end well
 * ends the install.
 */
async function unpackStepwise(
  input: TransferInput,
  dependencies: TransferDependencies,
  localFile: string,
): Promise<TransferOutcome> {
  dependencies.onPhase({kind: 'installing'});
  const prepared = await stepwiseRun(input, dependencies, 'prepare');
  if (prepared.kind === 'failed') {
    return prepared;
  }
  const unpacked = await stepwiseRun(input, dependencies, 'unpack', localFile);
  if (unpacked.kind === 'failed') {
    return unpacked;
  }
  const activated = await stepwiseRun(input, dependencies, 'activate');
  return activated.kind === 'transferred'
    ? {kind: 'transferred', installFolder: activated.installFolder}
    : activated;
}

/**
 * Installs the server archive on the host in the stepwise mode: the client downloads the archive or finds it in its
 * cache, and the host is never asked to download. A download that fails on the client fails the transfer with its own
 * kind, whatever the plan says about a fallback.
 */
export function stepwiseTransfer(
  input: TransferInput,
  dependencies: TransferDependencies,
): Promise<TransferOutcome> {
  return viaClientTo(input, dependencies, file =>
    unpackStepwise(input, dependencies, file),
  );
}
