/**
 * @fileoverview Whether the engine program can be started, asked of a program the window may not have: a switch whose
 * read of a configuration failed tells a program that cannot be spawned from a read that failed for its own reasons.
 * A program that starts and does not end is a program that spawns: the probe ends it after a few seconds.
 */

import type {EngineHost} from './engine-host.ts';

/** How long the probe lets the program run, in milliseconds. */
export const PROBE_MILLISECONDS = 5000;

/**
 * Whether `file` can be spawned: it is run with `--version`, and a failure to start it (ENOENT, EACCES) says it cannot.
 * An answer of any kind, and a run still going after {@link PROBE_MILLISECONDS} (which is ended), say it can.
 */
export async function programSpawns(
  engineFor: (file: string) => EngineHost,
  file: string,
  cancellation: AbortSignal,
  setTimer: (milliseconds: number, callback: () => void) => () => void,
): Promise<boolean> {
  const bounded = new AbortController();
  const cancelTimer = setTimer(PROBE_MILLISECONDS, () => {
    bounded.abort();
  });
  try {
    const started = await engineFor(file).run(
      ['--version'],
      {kind: 'none'},
      {cancellation: AbortSignal.any([cancellation, bounded.signal])},
    );
    return !(
      started.kind === 'failed' && /\b(?:ENOENT|EACCES)\b/.test(started.detail)
    );
  } finally {
    cancelTimer();
  }
}
