/**
 * @fileoverview The POSIX start scripts release descriptor 3, which the transport's wrapper points at the channel's
 * error stream: a process they leave running that kept it would hold the channel open after the script ended.
 */

import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {JOINED_ERRORS} from 'lib-host';
import {
  parseResult,
  type ScriptParameters,
  scriptFor,
} from '../../src/index.ts';
import {type FakeHost, parametersFor, runScript, single} from './fake-host.ts';
import {installHostHooks} from './bootstrap-script.fixture.ts';
import {placed} from './cli-stand-in.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

/** The most a script's pipes may stay open after it ended, in milliseconds; the stand-ins sleep for 20 s. */
const RELEASE_MILLISECONDS = 2000;

/** The row's own bound, above the 20 s the stand-ins hold a pipe, so that a leak fails the assertion and not the runner's timeout. */
const LONGEST_MILLISECONDS = 30_000;

/** What a run of a script under the wrapper gave: the time its pipes took to close and its output lines. */
interface Closed {
  milliseconds: number;
  lines: string[];
}

/** Runs `script` as `sh -c` after the wrapper's prefix, and waits for the close of every pipe, not for the exit. */
function closedAfter(
  host: FakeHost,
  script: string,
  environment: Readonly<Record<string, string>>,
): Promise<Closed> {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn('/bin/sh', ['-c', `${JOINED_ERRORS}${script}`], {
      env: {...host.environment, ...environment},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stdin.end();
    child.on('close', () => {
      resolve({
        milliseconds: Date.now() - started,
        lines: output.split('\n'),
      });
    });
  });
}

/** Whether the process `processId` is alive. */
function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** Ends the process `processId`, which the run left running. */
function ended(processId: number): void {
  try {
    process.kill(processId, 'SIGKILL');
  } catch {
    // It is gone already.
  }
}

describeHostScriptRuns(
  'the POSIX start scripts and descriptor 3 (card #3810)',
  () => {
    let host: FakeHost;
    installHostHooks(made => {
      host = made;
    });

    /** The close time of a start step's run, and whether the process it left is alive after, which the row then ends. */
    async function released(
      step: 'start' | 'startCli',
      parameters: ScriptParameters,
      environment: Readonly<Record<string, string>>,
    ): Promise<[boolean, boolean]> {
      const closed = await closedAfter(
        host,
        scriptFor(single(step), 'posixShell', parameters),
        environment,
      );
      const parsed = parseResult(closed.lines);
      const block = 'block' in parsed ? parsed.block : undefined;
      const processId = Number(
        step === 'start' ? block?.serverFacts.pid : block?.cliFacts.pid,
      );
      const usable = Number.isInteger(processId) && processId > 0;
      const remains = usable && alive(processId);
      if (usable) {
        ended(processId);
      }
      return [closed.milliseconds < RELEASE_MILLISECONDS, remains];
    }

    it('c3810-server: the server start line leaves the launcher running and every pipe closes within two seconds', async () => {
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(await released('start', parametersFor(), {}), [
        true,
        true,
      ]);
    }).timeout(LONGEST_MILLISECONDS);

    it('c3810-cli: the CLI start line leaves the CLI running and every pipe closes within two seconds', async () => {
      deepStrictEqual(
        await released('startCli', placed(host), {
          VSCODE_CLI_REQUIRE_TOKEN: 'tok-xyz',
        }),
        [true, true],
      );
    }).timeout(LONGEST_MILLISECONDS);
  },
);
