import {PassThrough} from 'node:stream';
import type {
  EngineHost,
  EngineProcess,
  EngineRunOutcome,
  EngineSpawn,
} from '../../src/engine/engine-host.ts';
import type {EngineOptions} from '../../src/engine/engine-host.ts';

/** An engine reply that exited with `status`. */
export function exited(
  status: number,
  stdout = '',
  stderr = '',
): EngineRunOutcome {
  return {kind: 'ran', status, stdout, stderr};
}

/** How a scripted engine answers a call by its short form: undefined for a plain success. */
export type EngineScript = (short: string) => EngineRunOutcome | undefined;

/** A live process that prints `outcome`'s texts, then exits with its status; a failed outcome is a spawn that failed. */
export function spawnedFrom(outcome: EngineRunOutcome): EngineSpawn {
  if (outcome.kind === 'failed') {
    return outcome;
  }
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const process: EngineProcess = {
    stdin: new PassThrough(),
    stdout,
    stderr,
    exited: new Promise(resolve => {
      setImmediate(() => {
        stdout.write(outcome.stdout);
        stderr.write(outcome.stderr);
        setImmediate(() => {
          resolve(outcome.status);
        });
      });
    }),
    kill: () => undefined,
  };
  return {kind: 'spawned', process};
}

/**
 * An engine that names each call by `shortOf`, records the names in order, and answers by `script`, or with exit 0
 * and `stdoutOf`'s text.
 */
export function scriptedEngine(
  shortOf: (argv: readonly string[]) => string,
  script: EngineScript,
  stdoutOf: (short: string) => string = () => '',
): {
  engine: Pick<EngineHost, 'run' | 'spawn'>;
  options: EngineOptions;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    engine: {
      // eslint-disable-next-line id-length -- the port's method is named run
      run: argv => {
        const short = shortOf(argv);
        calls.push(short);
        return Promise.resolve(script(short) ?? exited(0, stdoutOf(short)));
      },
      spawn: argv => {
        const short = shortOf(argv);
        calls.push(short);
        return Promise.resolve(
          spawnedFrom(script(short) ?? exited(0, stdoutOf(short))),
        );
      },
    },
    options: {cancellation: new AbortController().signal},
  };
}

/** What a promise settled with: its value, or the message it rejected with. */
export function settled<Value>(
  promise: Promise<Value>,
): Promise<Value | string> {
  return promise.catch(
    (error: unknown) => `rejected: ${(error as Error).message}`,
  );
}
