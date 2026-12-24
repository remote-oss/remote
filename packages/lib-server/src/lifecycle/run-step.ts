/**
 * @fileoverview Runs one bootstrap step over a host channel and reads its result block: the one place where a
 * script's output becomes a value.
 */

import {
  type ChannelFailure,
  type HostChannel,
  type Interpreter,
  type ScriptInput,
  type SessionLock,
  UNDECODED_SCRIPT_STATUS,
} from 'lib-host';
import {
  type BootstrapRequest,
  type ScriptParameters,
  scriptFor,
} from '../scripts/bootstrap.ts';
import {parseResult, type ResultBlock} from '../scripts/result-block.ts';

/** How one step ended. */
export type StepRun =
  | {kind: 'result'; block: ResultBlock; exitStatus: number}
  | {kind: 'noResultBlock'; exitStatus: number}
  | {kind: 'channelFailed'; failure: ChannelFailure};

/** What a step run may add to the script's own text. */
export interface StepOptions {
  /** Cancels the run; the channel reports it as `cancelled`. */
  cancellation: AbortSignal;
  /** What the script reads on its standard input; nothing when absent. */
  input?: ScriptInput;
  /** Variables added to the script's environment; they never appear in a command line (contracts §S10). */
  environment?: Readonly<Record<string, string>>;
  /** The names in `environment` whose values are secret; a name that looks secret must be among them. */
  secretVariables?: readonly string[];
  /** Receives every output line as it arrives, before the outcome is known. */
  onLine?: (line: string) => void;
  /** The host lock the step takes for the whole session of the shell it runs on, when the channel has one. */
  sessionLock?: SessionLock;
}

/** A variable name that looks secret: it must be marked as such where it is put into the environment. */
const SECRET_NAME = /TOKEN|SECRET|PASS|KEY|CRED|AUTH|COOKIE|PRIVATE/i;

/**
 * The steps whose scripts go to the host compressed, once the probe has said it has `gzip`: the long ones of a
 * reconnect. The probe itself goes as it is, since it is what finds out.
 */
const COMPRESSED_STEPS: ReadonlySet<BootstrapRequest['step']> = new Set([
  'start',
  'cleanup',
]);

/** The channels whose host reported `gzip` among its tools. */
const CHANNELS_WITH_GZIP = new WeakSet<HostChannel>();

/** Notes what the probe of `channel`'s host found: its start and clean-up scripts are sent compressed if it has `gzip`. */
export function rememberTools(
  channel: HostChannel,
  tools: readonly string[],
): void {
  if (tools.includes('gzip')) {
    CHANNELS_WITH_GZIP.add(channel);
  } else {
    CHANNELS_WITH_GZIP.delete(channel);
  }
}

/** The interpreter a host needs, from what its channel knows of it. */
export function interpreterOf(channel: HostChannel): Interpreter {
  return channel.platformHint() === 'windows' ? 'powershell' : 'posixShell';
}

/**
 * Runs the script of `request` and reads its result block. A channel failure is a value; a script that printed no
 * complete block is `noResultBlock`, which the caller treats as a closed channel.
 */
export async function runStep(
  channel: HostChannel,
  request: BootstrapRequest,
  parameters: ScriptParameters,
  options: StepOptions,
): Promise<StepRun> {
  const secretVariables = options.secretVariables ?? [];
  const unmarked = Object.keys(options.environment ?? {}).find(
    variable =>
      SECRET_NAME.test(variable) && !secretVariables.includes(variable),
  );
  if (unmarked !== undefined) {
    throw new Error(
      `the run variable ${unmarked} looks secret and is not marked`,
    );
  }
  const interpreter = interpreterOf(channel);
  const lines: string[] = [];
  const sentCompressed =
    interpreter === 'posixShell' &&
    COMPRESSED_STEPS.has(request.step) &&
    CHANNELS_WITH_GZIP.has(channel);
  const outcome = await channel.runScript(
    {
      script: scriptFor(request, interpreter, parameters),
      interpreter,
      ...(sentCompressed ? {compressed: true} : {}),
      environment: options.environment ?? {},
      ...(secretVariables.length === 0 ? {} : {secretVariables}),
      input: options.input ?? {kind: 'text', text: ''},
      ...(options.sessionLock === undefined
        ? {}
        : {sessionLock: options.sessionLock}),
      cancellation: options.cancellation,
    },
    line => {
      lines.push(line);
      options.onLine?.(line);
    },
  );
  if (outcome.kind === 'failed') {
    return {kind: 'channelFailed', failure: outcome.failure};
  }
  const parsed = parseResult(lines);
  if (
    sentCompressed &&
    !('block' in parsed) &&
    outcome.status === UNDECODED_SCRIPT_STATUS
  ) {
    options.onLine?.(
      `the host could not decode the compressed ${request.step} script (status ${String(outcome.status)})`,
    );
  }
  return 'block' in parsed
    ? {kind: 'result', block: parsed.block, exitStatus: outcome.status}
    : {kind: 'noResultBlock', exitStatus: outcome.status};
}
