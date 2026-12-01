/**
 * @fileoverview What a window's agent has not finished: a command it took and never reported as done or failed holds
 * the commands after it, since the agent runs one at a time. A failure that waits for the agent names it, so a window
 * whose agent is held by one command reads as that and not as a timeout of each command after it.
 */

import {section} from './connect-failure.ts';

/** One event of a window's agent that concerns a command. */
export interface AgentCommandEvent {
  event: string;
  time: number;
  id?: string;
  message?: string;
}

/** A command a row sent to a window: its id and its name. */
export interface SentCommandName {
  id: string;
  command?: string;
}

/**
 * The commands the agent took that no `done` or `failed` followed, as `<command> accepted <seconds> s ago`, oldest
 * first; none when it holds nothing.
 */
export function unfinishedCommands(
  events: readonly AgentCommandEvent[],
  commands: readonly SentCommandName[],
  now: number,
): string[] {
  const ended = new Set(
    events
      .filter(each => each.event === 'done' || each.event === 'failed')
      .map(each => each.id),
  );
  return events
    .filter(each => each.event === 'accepted' && !ended.has(each.id))
    .map(
      each =>
        `${commands.find(sent => sent.id === each.id)?.command ?? 'a command'} accepted ${String(Math.round((now - each.time) / 1000))} s ago`,
    );
}

/**
 * Whether the start of the agent that took command `commandId` ended before it answered: the command was accepted and
 * then either never answered or failed as `Canceled`, and the agent reported itself deactivated at or after that start
 * began. A later start never runs a command an earlier one accepted, so such a command will never be answered.
 */
export function stoppedBeforeAnswer(
  events: readonly AgentCommandEvent[],
  commandId: string,
): boolean {
  const accepted = events.find(
    each => each.event === 'accepted' && each.id === commandId,
  );
  if (accepted === undefined) {
    return false;
  }
  const ended = events.find(
    each =>
      (each.event === 'done' || each.event === 'failed') &&
      each.id === commandId,
  );
  const unanswered =
    ended === undefined ||
    (ended.event === 'failed' && ended.message === 'Canceled');
  if (!unanswered) {
    return false;
  }
  // The start that took the command is the latest one activated at or before the acceptance; its stop is a deactivation at or after it began.
  const startedAt = events
    .filter(each => each.event === 'activated' && each.time <= accepted.time)
    .reduce(
      (latest, each) => Math.max(latest, each.time),
      Number.NEGATIVE_INFINITY,
    );
  return events.some(
    each => each.event === 'deactivated' && each.time >= startedAt,
  );
}

/**
 * What a wait for a window's agent says of what holds it: the commands it took and has not finished, and its last
 * events, each read in its own section, so a read that throws (a file the agent is writing) is told in its place and
 * never replaces the timeout it explains.
 */
export function holdingText(
  held: () => readonly string[],
  last: () => readonly unknown[],
): string {
  return [
    section('the commands its agent took and has not finished', () =>
      JSON.stringify(held()),
    ),
    section('its last events', () => JSON.stringify(last())),
  ].join('; ');
}

/**
 * The folder of the window whose agent logs in `logFolder`: the editor keeps each window's logs, its renderer log
 * among them, in a `window<number>` folder, and the agent's own folder is below it. Undefined when the path has none.
 */
export function windowFolderOf(logFolder: string): string | undefined {
  return /^(.*[\\/]window\d+)(?:[\\/]|$)/u.exec(logFolder)?.[1];
}
