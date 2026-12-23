/**
 * @fileoverview The pre-connection script step: it asks the user before a script runs, remembers the choice not to be
 * asked again for the contents it was given, runs the script on the local machine with its output in the log, and
 * fails the connect when the script does.
 */

import {systemProgramPath} from 'lib-host';
import path from 'node:path';
import {hostAlias} from 'lib-server';
import type {FailureReason} from 'lib-authority';
import type {FailureHint, ProcessHandle} from 'lib-ssh';
import {contentHashOf} from '../preconnect/approvals.ts';
import type {PreconnectPorts} from '../preconnect/ports.ts';
import {expandedPath, programPath} from '../preconnect/script-path.ts';
import {english, textOfId} from '../surfaces/failure-strings.ts';
import {type PreconnectChoice, preconnectChoiceOf} from './host-settings.ts';
import type {ConnectSteps, StepResult} from './steps.ts';

/** What the step reads and shows. */
export interface PreconnectStepDependencies {
  /** The value of `remote.SSH.preconnect`, as the user wrote it; read for each connect. */
  setting: () => unknown;
  ports: PreconnectPorts;
  /** Tells that the script's stage began, which shows its progress text until the step ends. */
  onRunning: () => void;
  /** Wraps a question so that the progress opens before it is shown. */
  prompting: <Arguments extends unknown[], Result>(
    question: (...argumentList: Arguments) => Result,
  ) => (...argumentList: Arguments) => Result;
}

/** The failure of the step, with the text it shows after the host's name; none for a wait that was given up. */
type Failure = Extract<StepResult<undefined>, {kind: 'failed'}>;

/** The name of the stage's word for each kind of value that is not a path. */
const VALUE_KIND_IDS = {
  number: 'preconnectValueNumber',
  boolean: 'preconnectValueBoolean',
  object: 'preconnectValueObject',
  list: 'preconnectValueList',
} as const;

/** The setting that names the script, which the hint's first mitigation names. */
const PRECONNECT_SETTING = 'remote.SSH.preconnect';

/** The prefix of the script's output lines in the log, which the hint's last mitigation names. */
const OUTPUT_PREFIX = '[preconnect]';

/** The variable that carries the script's path to the wrapper, so that the path is never in the command text. */
export const PATH_VARIABLE = 'REMOTE_OSS_PRECONNECT_SCRIPT';

/** The line start with which the wrapper says on standard error that PowerShell refused to run the script. */
export const REFUSAL_MARKER = 'remote-oss-preconnect-refused:';

/**
 * What Windows PowerShell runs for a script: it reads the path from {@link PATH_VARIABLE} into a local
 * and removes the variable, so that the script never sees it; it runs the script and exits with the script's own exit
 * code, or 0 when the script set none; and it catches PowerShell's security refusal (the execution policy) alone,
 * which it writes as one {@link REFUSAL_MARKER} line before it exits 1. The machine's execution policy is not changed.
 */
export const POWERSHELL_WRAPPER = [
  `$target = $env:${PATH_VARIABLE};`,
  `Remove-Item Env:${PATH_VARIABLE};`,
  'try { & $target }',
  'catch [System.Management.Automation.PSSecurityException] {',
  `[Console]::Error.WriteLine('${REFUSAL_MARKER}' + ($_.Exception.Message -replace '\\s+', ' '));`,
  'exit 1',
  '};',
  'if ($null -eq $LASTEXITCODE) { exit 0 } else { exit $LASTEXITCODE }',
].join(' ');

/** What each Windows PowerShell of a run is started with: no profile and no prompt. */
const POWERSHELL_FLAGS = ['-NoProfile', '-NonInteractive'] as const;

/** A text as a PowerShell string of single quotes, which holds every character as it is. */
function quoted(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/**
 * What the outer Windows PowerShell runs: the inner one, by its full path and with the wrapper as its command, and then
 * its exit code. The host's job on Windows ends what the host starts when the host ends, and not what that process
 * starts in turn, so the inner process, the host's grandchild, outlives a window's reload, as a script does on POSIX.
 */
function outerCommandOf(inner: string): string {
  return `& ${quoted(inner)} ${POWERSHELL_FLAGS.join(' ')} -Command ${quoted(POWERSHELL_WRAPPER)}; exit $LASTEXITCODE`;
}

/** What the outer Windows PowerShell is started with: no profile, no prompt, and the outer command. */
function powershellArgumentsOf(inner: string): string[] {
  return [...POWERSHELL_FLAGS, '-Command', outerCommandOf(inner)];
}

/**
 * Windows PowerShell by its full path in the system folder: a program named without one is looked for in the current
 * folder first, where a planted `powershell.exe` would run before the connect (ADR-0018).
 */
function powershellPath(environment: Readonly<Record<string, string>>): string {
  return systemProgramPath(
    'WindowsPowerShell\\v1.0\\powershell.exe',
    environment,
  );
}

/** The hint a failed script leaves for the troubleshooting view: the same text as the log's line, and what to try. */
function hintOf(detail: string): FailureHint {
  return {
    status: 'PreconnectScriptFailure',
    message: `The pre-connect script has failed (${detail})`,
    mitigations: [
      {id: 'S155', values: [PRECONNECT_SETTING]},
      {id: 'S059', values: []},
      {id: 'S019', values: [OUTPUT_PREFIX]},
    ],
    resources: [],
  };
}

/** One piece of output as a log line: the text without one trailing line end, a carriage return and a line feed or a line feed alone. */
function lineOf(chunk: string): string {
  if (chunk.endsWith('\r\n')) {
    return chunk.slice(0, -2);
  }
  return chunk.endsWith('\n') ? chunk.slice(0, -1) : chunk;
}

/**
 * One stream of the script's output as log lines, each chunk one line without its line end. A chunk that ends in a
 * carriage return waits for the next one: a line feed that starts it completes the line end, which is then cut whole
 * wherever the chunks were broken, and any other start, or the end of the stream, shows the carriage return as text.
 */
function outputLog(log: (line: string) => void): {
  write: (chunk: string) => void;
  end: () => void;
} {
  let waiting: string | undefined;
  let ended = false;
  return {
    write: chunk => {
      let text = chunk;
      if (waiting !== undefined) {
        const earlier = waiting;
        waiting = undefined;
        if (text.startsWith('\n')) {
          log(earlier);
          text = text.slice(1);
          if (text === '') {
            return;
          }
        } else {
          log(`${earlier}\r`);
        }
      }
      if (!ended && text.endsWith('\r')) {
        waiting = text.slice(0, -1);
        return;
      }
      log(lineOf(text));
    },
    end: () => {
      ended = true;
      if (waiting !== undefined) {
        log(`${waiting}\r`);
        waiting = undefined;
      }
    },
  };
}

/** PowerShell's refusal that the wrapper wrote on standard error, trimmed; none when the text holds no such line. */
function refusalIn(errorText: string): string | undefined {
  for (const line of errorText.split(/\r?\n/u)) {
    if (line.startsWith(REFUSAL_MARKER)) {
      const refusal = line.slice(REFUSAL_MARKER.length).trim();
      return refusal === '' ? undefined : refusal;
    }
  }
  return undefined;
}

/** The message of whatever a port rejected with. */
function messageOf(error: unknown): string {
  return (error as Error).message;
}

/** The step over `remote.SSH.preconnect`. */
export function preconnectStep(
  dependencies: PreconnectStepDependencies,
): ConnectSteps['preconnect'] {
  const {ports} = dependencies;
  const {logger} = ports;
  const askUser = dependencies.prompting(
    (path: string, changed: boolean, cancellation: AbortSignal) =>
      ports.dialog.askUser(path, changed, cancellation),
  );

  /** The failure with this text, the error line the log gets for it and the hint the summary of the step names. */
  function failed(reason: FailureReason, detail: string): Failure {
    logger.error(`the pre-connection script failed: ${detail}`);
    ports.recordHint(hintOf(detail));
    return {
      kind: 'failed',
      failure: {kind: 'preconnectFailed', reason},
    };
  }

  function failedWithText(detail: string): Failure {
    return failed({text: detail}, detail);
  }

  /** The failure of a value that is not a path, naming the host and the kind of the value. */
  function notAPath(
    alias: string,
    choice: Extract<PreconnectChoice, {kind: 'notAPath'}>,
  ): Failure {
    const kindId = VALUE_KIND_IDS[choice.valueKind];
    const reason: FailureReason = {
      id: 'preconnectNotAPath',
      values: [alias, {id: kindId, values: []}],
    };
    // The detail of the log and of the hint has no full stop: the reason of the dialog carries it.
    return failed(
      reason,
      textOfId('preconnectNotAPath', english, [
        alias,
        textOfId(kindId, english),
      ]).replace(/\.$/u, ''),
    );
  }

  /** Runs the script at `expanded` and waits for it to end or for the connect to stop waiting. */
  async function runScript(
    expanded: string,
    cancellation: AbortSignal,
  ): Promise<StepResult<undefined>> {
    const program = programPath(expanded, ports.workingDirectory);
    try {
      if (!(await ports.exists(program))) {
        return failedWithText(`script not found: ${expanded}`);
      }
    } catch (error) {
      return failedWithText(messageOf(error));
    }
    const windows = ports.platform === 'windows';
    // The type is read after the question and the existence, so that a relative path that is not there is never told
    // as an unsupported type.
    if (windows && path.win32.extname(expanded).toLowerCase() !== '.ps1') {
      return failed({id: 'S153', values: []}, textOfId('S153', english));
    }
    if (cancellation.aborted) {
      return {kind: 'failed', failure: {kind: 'preconnectFailed'}};
    }
    logger.info(`running the pre-connection script ${expanded}`);
    let handle: ProcessHandle;
    try {
      handle = await ports.spawner({
        program: windows ? powershellPath(ports.environment) : program,
        programArguments: windows
          ? powershellArgumentsOf(powershellPath(ports.environment))
          : [],
        environment: windows
          ? {...ports.environment, [PATH_VARIABLE]: program}
          : ports.environment,
        cwd: ports.workingDirectory,
      });
    } catch (error) {
      return failedWithText(messageOf(error));
    }
    const output = outputLog(line => {
      logger.info(`[preconnect] ${line}`);
    });
    const errors = outputLog(line => {
      logger.info(`[preconnect (stderr)] ${line}`);
    });
    handle.onOutput(output.write);
    let errorText = '';
    handle.onError(chunk => {
      errorText += chunk;
      errors.write(chunk);
    });
    const ended = new Promise<number | undefined>(resolve => {
      handle.onExit(resolve);
    });
    handle.endInput();
    const stopped = new Promise<'stopped'>(resolve => {
      if (cancellation.aborted) {
        resolve('stopped');
        return;
      }
      cancellation.addEventListener('abort', () => {
        resolve('stopped');
      });
    });
    const outcome = await Promise.race([ended, stopped]);
    output.end();
    errors.end();
    if (outcome === 'stopped') {
      logger.info(
        'the pre-connection step stopped waiting; the script is left to finish',
      );
      return {kind: 'failed', failure: {kind: 'preconnectFailed'}};
    }
    if (outcome === 0) {
      return {kind: 'done', value: undefined};
    }
    if (outcome === undefined) {
      return failedWithText('ended by a signal');
    }
    const refusal = windows ? refusalIn(errorText) : undefined;
    return failedWithText(refusal ?? `non-zero exit code ${String(outcome)}`);
  }

  /** The contents of the file, or the failure that its reading gave. */
  async function contentsOf(
    expanded: string,
  ): Promise<{bytes: Uint8Array} | {failure: Failure}> {
    try {
      return {bytes: await ports.readFile(expanded)};
    } catch (error) {
      return {failure: failedWithText(messageOf(error))};
    }
  }

  return async (input, cancellation) => {
    const alias = hostAlias(input.target);
    const choice = preconnectChoiceOf(dependencies.setting(), alias);
    if (choice.kind === 'none') {
      return {kind: 'done', value: undefined};
    }
    dependencies.onRunning();
    if (choice.kind === 'notAPath') {
      return notAPath(alias, choice);
    }
    const expanded = expandedPath(choice.path, ports.home);
    const stored = ports.approvals.hashFor(expanded);
    let changed = false;
    if (stored !== undefined) {
      const read = await contentsOf(expanded);
      if ('failure' in read) {
        return read.failure;
      }
      if (contentHashOf(read.bytes) === stored) {
        return runScript(expanded, cancellation);
      }
      logger.info(
        "the pre-connection script's contents have changed since the last confirmation",
      );
      changed = true;
    }
    const answer = await askUser(expanded, changed, cancellation);
    if (answer === 'aborted') {
      return {kind: 'failed', failure: {kind: 'preconnectFailed'}};
    }
    if (answer === 'skip') {
      logger.info('the user skipped the pre-connection script');
      return {kind: 'done', value: undefined};
    }
    if (answer === 'allowAlways') {
      const read = await contentsOf(expanded);
      if ('failure' in read) {
        return read.failure;
      }
      await ports.approvals.remember(expanded, contentHashOf(read.bytes));
    }
    return runScript(expanded, cancellation);
  };
}
