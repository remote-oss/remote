/**
 * @fileoverview The host channel: how the server lifecycle runs a script on a remote side and puts a file there,
 * whatever carries it (an SSH connection, a container's exec, a WSL distribution).
 */

/** The interpreter a script is written for. */
export type Interpreter = 'posixShell' | 'powershell';

/** What a channel knows of the remote side's operating system before any probe has run. */
export type PlatformHint = 'linux' | 'macOS' | 'windows' | 'unknown';

/**
 * Why a channel could not complete an operation. The set is closed: an implementation maps every error of its
 * transport to one of these.
 */
export type ChannelFailureKind =
  | 'channelClosed'
  | 'spawnFailed'
  | 'copyToolMissing'
  | 'copyFailed'
  | 'timeout'
  | 'cancelled';

/** A failed operation: its kind, and the transport's original message. */
export interface ChannelFailure {
  kind: ChannelFailureKind;
  detail: string;
}

/**
 * What a script reads on its standard input, which is closed after it: a text, or the bytes of a local file
 * streamed unchanged.
 */
export type ScriptInput =
  {kind: 'text'; text: string} | {kind: 'file'; localFile: string};

/**
 * The host lock a run takes for the whole session of the shell it runs on: `open` has the session shell open the lock
 * file on descriptor 9 before the script, so the script locks it and the lock lasts as long as the shell; `release`
 * is a run of its own that gives the descriptor up, and the file with it when the session held the lock. A channel
 * with no long-lived shell ignores it.
 */
export interface SessionLock {
  path: string;
  action: 'open' | 'release';
}

/**
 * The status of a run whose compressed script could not be decoded on the host: nothing ran. It is the one a shell
 * gives a command it cannot run, less two, so that no script of ours ends with it.
 */
export const UNDECODED_SCRIPT_STATUS = 125;

/** A script to run on the remote side. */
export interface ScriptRequest {
  script: string;
  interpreter: Interpreter;
  /** Variables added to the remote environment for this script only. */
  environment: Readonly<Record<string, string>>;
  /**
   * The names in `environment` whose values are secret: a channel or a decorator that logs the run's output names
   * those values, whatever their length.
   */
  secretVariables?: readonly string[];
  /** A local file that does not exist fails the run with `spawnFailed`, naming the file, before anything runs. */
  input: ScriptInput;
  /** The session-wide host lock of this run; absent for a run that takes none. */
  sessionLock?: SessionLock;
  /**
   * Whether a channel that has a shell session may send the script gzip-compressed and base64-encoded, to be decoded
   * on the host into the same text: only for a host whose probe reported `gzip`. A channel that cannot ignores it.
   */
  compressed?: boolean;
  cancellation: AbortSignal;
}

/** A local file to place on the remote side. */
export interface CopyRequest {
  localFile: string;
  remotePath: string;
  cancellation: AbortSignal;
  /**
   * Told when the copy's login shows an input to the user (true) and when that input closes (false). A copy that
   * runs as a process of its own, with no askpass program in its environment, can ask nothing and tells nothing.
   */
  onInput?: (open: boolean) => void;
}

/** A script that ran to its end. Its status is a result for the caller to interpret, never a failure. */
interface ScriptExited {
  kind: 'exited';
  status: number;
}

/** A file that reached the remote side. */
interface FileCopied {
  kind: 'copied';
}

/** An operation the channel could not complete. */
export interface OperationFailed {
  kind: 'failed';
  failure: ChannelFailure;
}

/** How a `runScript` call ended. */
export type ScriptOutcome = ScriptExited | OperationFailed;

/** How a `copyToHost` call ended. */
export type CopyOutcome = FileCopied | OperationFailed;

/**
 * The narrow interface between the server lifecycle and a transport. A channel never interprets a script's
 * output and never retries an operation by itself. Every channel keeps three rules, which `testing/channel-contract.ts`
 * checks:
 * - A cancel ends the script's whole process tree: the shell and each descendant still parented under it, TERM first
 *   and KILL after 5 s, before the run reports `cancelled`. A process that left the tree by being re-parented, such as
 *   a server started on purpose to outlive its script, is untouched. A remote channel runs `TREE_KILL_SCRIPT` for the
 *   shell's pid; a local one may signal the script's own process group.
 * - The script's lines are its standard output and standard error as one stream, in order: `JOINED_ERRORS` leads the
 *   shell's program.
 * - A line with no line end yet holds at most `LONGEST_PENDING_LINE` characters before it is told as a line
 *   (`BoundedLines`), and writes wait for the transport to drain where it has a drain signal.
 */
export interface HostChannel {
  /**
   * Runs a script. `onLine` receives each output line in the order the script wrote it, all of them before the
   * outcome settles.
   */
  runScript(
    request: ScriptRequest,
    onLine: (line: string) => void,
  ): Promise<ScriptOutcome>;

  /** Places a local file at a path on the remote side. */
  copyToHost(request: CopyRequest): Promise<CopyOutcome>;

  /**
   * The key that names the host in locks and records: the host as the user wrote it, a container id, or a
   * distribution name.
   */
  identity(): string;

  /** The remote side's operating system as far as the transport knows it without a probe. */
  platformHint(): PlatformHint;

  /**
   * A path at which the host reads a client file directly, without a copy, or undefined when it cannot. Callers
   * ask through `hostPathOf`, which also covers a channel without this operation.
   */
  clientPathOnHost?(localFile: string): Promise<string | undefined>;
}

/**
 * The operations of `channel` other than `runScript`, each calling `channel`'s own: a decorator of `runScript` spreads
 * them into its result, which a spread of `channel` itself cannot do for a channel that is a class instance, whose
 * methods are on its prototype.
 */
export function operationsOf(
  channel: HostChannel,
): Omit<HostChannel, 'runScript'> {
  return {
    copyToHost: request => channel.copyToHost(request),
    identity: () => channel.identity(),
    platformHint: () => channel.platformHint(),
    clientPathOnHost: localFile => hostPathOf(channel, localFile),
  };
}

/** A failed outcome of `kind` whose detail is the message of the value an implementation caught. */
export function failFrom(
  kind: ChannelFailureKind,
  caught: unknown,
): OperationFailed {
  return {
    kind: 'failed',
    failure: {
      kind,
      detail: caught instanceof Error ? caught.message : String(caught),
    },
  };
}

/**
 * The path at which the channel's host reads a client file directly, or undefined when it cannot: the channel has
 * no such operation, finds no path, or fails to answer.
 */
export async function hostPathOf(
  channel: HostChannel,
  localFile: string,
): Promise<string | undefined> {
  try {
    return await channel.clientPathOnHost?.(localFile);
  } catch {
    // A channel that cannot answer has no direct path; the caller copies the file instead.
    return undefined;
  }
}

/** The output lines of `request` run on `channel`, when it ran and ended with status 0; undefined when it did not. */
export async function linesOfScript(
  channel: Pick<HostChannel, 'runScript'>,
  request: ScriptRequest,
): Promise<string[] | undefined> {
  const lines: string[] = [];
  const outcome = await channel.runScript(request, line => {
    lines.push(line);
  });
  return outcome.kind === 'failed' || outcome.status !== 0 ? undefined : lines;
}
