/**
 * @fileoverview Running one script on a host through its channel and keeping what it printed, line by line.
 */

import type {HostChannel, ScriptRequest} from 'lib-host';

/** How a script ended: with a status and the lines it printed, or not run at all. */
export type ScriptLines =
  | {kind: 'ran'; status: number; lines: string[]}
  | {kind: 'failed'; detail: string};

/** Runs `request` on `channel` and gives its status with its output lines. */
export async function runScriptLines(
  channel: HostChannel,
  request: ScriptRequest,
): Promise<ScriptLines> {
  const lines: string[] = [];
  const outcome = await channel.runScript(request, line => lines.push(line));
  return outcome.kind === 'failed'
    ? {kind: 'failed', detail: outcome.failure.detail}
    : {kind: 'ran', status: outcome.status, lines};
}
