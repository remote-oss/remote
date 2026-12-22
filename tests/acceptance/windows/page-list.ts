/**
 * @fileoverview What the harness reads of the editor's page list without a window's agent: which page a folder-less
 * local window owns when several pages carry its title, who remembers each page for a failure to name, whether a closed
 * window's page has left the list, and the debugging port's own list. The choices here never ask an agent, so a window whose
 * agent is busy with a command that waits on a pick or a dialog still finds its page.
 */

import {redact} from 'lib-log';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {NoAnswerError} from './page-protocol.ts';

/** A target of the debugging port's list. */
export interface DebugTarget {
  /** The target's id, which a window's page keeps for as long as the window lives, a reload in place included. */
  id: string;
  type: string;
  title: string;
  webSocketDebuggerUrl?: string;
}

/** The id of the page each window's name was last found by, while the window lives. */
export const REMEMBERED_PAGES = new Map<string, string>();

/**
 * The page of window `name` among `candidates`, the pages whose titles fit its state. A page the window remembered is
 * the one when it is there. Otherwise the one candidate; or, of several, the one that no other open window
 * remembered: two folder-less windows have the same title, but each keeps its own page's id. Nothing when it stays
 * ambiguous.
 */
export function pageAmong(
  candidates: readonly DebugTarget[],
  name: string,
  remembered: ReadonlyMap<string, string>,
  open: (window: string) => boolean,
): DebugTarget | undefined {
  const own = candidates.find(page => page.id === remembered.get(name));
  if (own !== undefined || candidates.length === 1) {
    return own ?? candidates[0];
  }
  const taken = new Set(
    [...remembered]
      .filter(([other]) => other !== name && open(other))
      .map(([, pageId]) => pageId),
  );
  const left = candidates.filter(page => !taken.has(page.id));
  return left.length === 1 ? left[0] : undefined;
}

/**
 * The page of the local window among `found` when two or more pages are titled `[]`: the one it remembered, else the one no
 * other open window remembered. This is what its state would give too, since a local window with no folder is the one
 * whose title is `[]`, but it asks no agent: the window's agent may be running the command that opened a pick the row waits
 * for, and it takes no other command until that pick closes. Nothing when the pages stay ambiguous, which the caller
 * leaves to its state and its wait.
 */
export function localPageAmong(
  found: readonly DebugTarget[],
  remembered: ReadonlyMap<string, string>,
  open: (window: string) => boolean,
): DebugTarget | undefined {
  return pageAmong(
    found.filter(page => page.title === '[]'),
    'local',
    remembered,
    open,
  );
}

/** How many pages, how long a title, how many remembering windows and how long a window's name a description keeps. */
const DESCRIBED_PAGES = 12;
const DESCRIBED_TITLE = 80;
const DESCRIBED_OWNERS = 4;
const DESCRIBED_NAME = 40;

/** `text` cut to `width` characters, with an ellipsis where it was cut. */
function cutTo(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, width)}…`;
}

/** Whether the window's agent gave its state when the page choice asked for it. */
export type AgentAnswer = 'not asked' | 'gave its state' | 'gave no state';

/**
 * What a failure says of a window's agent: how many times it reported being activated and deactivated, and whether it
 * answered the page choice, so that a window whose own page is listed but whose agent never answers is told apart from
 * a page that cannot be chosen among several.
 */
export function agentDescription(
  events: readonly string[],
  answer: AgentAnswer,
): string {
  const activated = events.filter(each => each === 'activated').length;
  const deactivated = events.filter(each => each === 'deactivated').length;
  return `its agent: activated ${String(activated)}, deactivated ${String(deactivated)}, ${answer}`;
}

/** The part of an agent's event that tells when a window activated or deactivated. */
export interface TimedEvent {
  event: string;
  time: number;
}

/**
 * The windows whose agent activated after window `own` last deactivated: a window that restarted its extension host
 * and came back under another name shows there as a name that has no window of its own. Their names, in order; none
 * when `own` never deactivated.
 */
export function activatedSinceDeactivation(
  own: readonly TimedEvent[],
  others: ReadonlyMap<string, readonly TimedEvent[]>,
): string[] {
  const deactivations = own
    .filter(each => each.event === 'deactivated')
    .map(each => each.time);
  if (deactivations.length === 0) {
    return [];
  }
  const since = Math.max(...deactivations);
  return [...others]
    .filter(([, events]) =>
      events.some(each => each.event === 'activated' && each.time > since),
    )
    .map(([name]) => name)
    .sort();
}

/** How many lines, and how long a line, the tail of a log in a failure keeps. */
const LOG_TAIL_LINES = 12;
const LOG_TAIL_WIDTH = 200;

/**
 * The last lines of `text`, each cut at 200 characters, at most `lines` (twelve unless given), as one line with ` | ` between them. CI logs are
 * public, so what is kept is redacted after the cap (R-26): a run of 32 or more word characters prints `[redacted]`.
 */
export function logTail(text: string, lines = LOG_TAIL_LINES): string {
  return redact(
    text
      .split('\n')
      .filter(line => line !== '')
      .slice(-lines)
      .map(line => cutTo(line, LOG_TAIL_WIDTH))
      .join(' | '),
    [],
  );
}

/** A wait for a condition to turn true, and the way to end it. */
export interface Watch {
  /** Resolves with `true` the first time the condition holds when checked; never resolves once stopped. */
  turned: Promise<true>;
  /** Stops the checks. */
  stop(): void;
}

/**
 * Checks `condition` every `intervalMilliseconds` until it holds. A page choice that waits for the window's agent
 * watches whether the window has come back meanwhile: the agent that was asked may be busy with the very command the
 * row started (a pick it opened), so its answer may never come, while the window's remembered page is there to take.
 */
export function watchUntil(
  condition: () => boolean,
  intervalMilliseconds: number,
): Watch {
  let timer: NodeJS.Timeout | undefined;
  const turned = new Promise<true>(resolve => {
    timer = setInterval(() => {
      if (condition()) {
        clearInterval(timer);
        resolve(true);
      }
    }, intervalMilliseconds);
  });
  return {
    turned,
    stop() {
      clearInterval(timer);
    },
  };
}

/**
 * What a page choice gets from asking the window's agent for its state: the state when it arrives first, `'came back'`
 * when `back` turns first (the window's agent restarted meanwhile and may be busy with the row's own command), and
 * `undefined` when `remaining` milliseconds pass. The watch is stopped whichever comes first.
 */
export async function stateOrComeBack<State>(
  state: Promise<State>,
  remaining: number,
  back: Watch | undefined,
): Promise<State | 'came back' | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      state,
      new Promise<undefined>(resolve => {
        timer = setTimeout(resolve, remaining, undefined);
      }),
      ...(back === undefined
        ? []
        : [back.turned.then((): 'came back' => 'came back')]),
    ]);
  } finally {
    clearTimeout(timer);
    back?.stop();
  }
}

/** How often a page choice that waits for the agent checks whether the window has come back, in milliseconds. */
const WINDOW_WATCH_MILLISECONDS = 200;

/**
 * What a page choice goes on with after asking window `window`'s agent for its state: the state, or nothing, which ends
 * this attempt so that the next one starts again, with the window's remembered page when it is open then. Nothing comes
 * when `remaining` milliseconds pass, and at once when the window was not open as the wait began (`open(window)`: it was
 * between two extension hosts) and has come back before the state does. The agent may be busy with the very command
 * the row started, a pick it opened, and answer nothing until the pick closes.
 */
export async function askedState<State>(
  askForState: () => Promise<State>,
  window: string,
  open: (window: string) => boolean,
  remaining: number,
): Promise<State | undefined> {
  const state = askForState();
  state.catch(() => undefined);
  const answer = await stateOrComeBack(
    state,
    remaining,
    open(window)
      ? undefined
      : watchUntil(() => open(window), WINDOW_WATCH_MILLISECONDS),
  );
  return answer === 'came back' ? undefined : answer;
}

/** Whether the agent gave its state to the page choice: `state` is what the wait for it returned. */
export function answerOf(state: object | undefined): AgentAnswer {
  return state === undefined ? 'gave no state' : 'gave its state';
}

/**
 * What a failure says of the window's restart: the windows whose agent activated after its last deactivation, and the
 * tail of the extension host's log, `exthost.log` in the folder above the one its last `activated` reported. `readLog`
 * gives a file's text, or nothing when there is none.
 */
export function restartDescription(
  own: ReadonlyArray<TimedEvent & {logFolder?: string}>,
  others: ReadonlyMap<string, readonly TimedEvent[]>,
  readLog: (file: string) => string | undefined,
): string {
  const logFolder = own.findLast(each => each.event === 'activated')?.logFolder;
  const logText =
    logFolder === undefined
      ? undefined
      : readLog(path.join(path.dirname(logFolder), 'exthost.log'));
  return `activated since its last deactivation: ${JSON.stringify(activatedSinceDeactivation(own, others))}; its extension host log: ${
    logText === undefined ? 'not found' : logTail(logText)
  }`;
}

/**
 * The pages of `found` as a failure names them: each title with the start of its id and the windows that remember it,
 * a closed one marked, so that a wait that ends on two pages with one title says which is whose. It is bounded by
 * construction: the first twelve pages, a title cut at 80 characters, four remembering windows with their names cut at
 * 40, and an `and N more` tail for what is left out.
 */
export function pagesDescription(
  found: readonly DebugTarget[],
  remembered: ReadonlyMap<string, string>,
  open: (window: string) => boolean,
): string {
  const described = found.slice(0, DESCRIBED_PAGES).map(page => {
    const owners = [...remembered]
      .filter(([, pageId]) => pageId === page.id)
      .map(
        ([window]) =>
          `${cutTo(window, DESCRIBED_NAME)}${open(window) ? '' : ' (closed)'}`,
      );
    const names =
      owners.length > DESCRIBED_OWNERS
        ? `${owners.slice(0, DESCRIBED_OWNERS).join(', ')} and ${String(owners.length - DESCRIBED_OWNERS)} more`
        : owners.join(', ');
    return `${cutTo(page.title, DESCRIBED_TITLE)} #${page.id.slice(0, 8)} ${owners.length === 0 ? 'remembered by none' : `remembered by ${names}`}`;
  });
  const left = found.length - described.length;
  return left > 0
    ? `${described.join('; ')}; and ${String(left)} more`
    : described.join('; ');
}

/**
 * The pages of `found` that no open window remembers: what the editor still lists once every window of the launch is
 * closed. The folder-less local window owns the one `[]` page that no other window remembers, whether or not a suite
 * remembered it (most do not), so that page is no leftover; with two such pages it is not known which is the local
 * window's, and both are told.
 */
export function pagesOfNoOpenWindow(
  found: readonly DebugTarget[],
  remembered: ReadonlyMap<string, string>,
  open: (window: string) => boolean,
): DebugTarget[] {
  const local = localPageAmong(found, remembered, open);
  const owners = new Map(remembered);
  if (local !== undefined && open('local')) {
    owners.set('local', local.id);
  }
  return found.filter(
    page =>
      ![...owners].some(
        ([window, pageId]) => pageId === page.id && open(window),
      ),
  );
}

/**
 * What to say of the pages that stay in the editor's list once the windows are closed, and what has been said by now:
 * the note names the pages of `pagesOfNoOpenWindow` when they differ from those `told` names, and says nothing for the
 * same pages again or for none. `told` is the identifiers of the pages last told, empty after a list with none, so that
 * pages that come back are told again.
 */
export function leftoverNote(
  found: readonly DebugTarget[],
  remembered: ReadonlyMap<string, string>,
  open: (window: string) => boolean,
  told: string,
): {note: string | undefined; told: string} {
  const leftover = pagesOfNoOpenWindow(found, remembered, open);
  const identifiers = leftover.map(page => page.id).join(',');
  if (identifiers === told || leftover.length === 0) {
    return {note: undefined, told: identifiers};
  }
  return {
    note: `${String(leftover.length)} pages of the editor's list that no open window remembers: ${pagesDescription(leftover, remembered, open)}`,
    told: identifiers,
  };
}

/** The port the editor chose, read from the file it writes in the launch's user-data folder; none while there is no port. */
export function portIn(file: string): number | undefined {
  const port = existsSync(file)
    ? Number.parseInt(readFileSync(file, 'utf8').split('\n')[0] ?? '', 10)
    : Number.NaN;
  return Number.isInteger(port) ? port : undefined;
}

/**
 * How long the debugging port's list may take to answer, in milliseconds. The list is one small document the editor
 * answers at once; half a minute is far over any answer and under a row's own limit.
 */
const LIST_MILLISECONDS = 30_000;

/**
 * The targets the debugging port at `port` lists now, of every type. A port that accepts and does not answer within
 * `milliseconds` fails with a {@link NoAnswerError} that names the port and the list.
 */
export async function listedTargets(
  port: number,
  milliseconds: number = LIST_MILLISECONDS,
): Promise<DebugTarget[]> {
  try {
    const answer = await fetch(`http://127.0.0.1:${String(port)}/json/list`, {
      signal: AbortSignal.timeout(milliseconds),
    });
    return (await answer.json()) as DebugTarget[];
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === 'TimeoutError') {
      throw new NoAnswerError(
        `the debugging port ${String(port)}: no answer within ${String(Math.round(milliseconds / 100) / 10)} s to its list of targets`,
      );
    }
    throw caught;
  }
}

/** The pages the editor lists now; none when the port or its list cannot be read, or does not answer in time. */
export async function listedPages(
  userDataFolder: string,
): Promise<DebugTarget[] | undefined> {
  const port = portIn(path.join(userDataFolder, 'DevToolsActivePort'));
  if (port === undefined) {
    return undefined;
  }
  try {
    return (await listedTargets(port)).filter(target => target.type === 'page');
  } catch {
    return undefined;
  }
}

/** What a close says when the window's page is still listed after its bound: the window, the page and the list's size. */
export function lingeringPageNote(
  window: string,
  pageId: string,
  listedCount: number,
  milliseconds: number,
): string {
  return `the page of window ${window} (#${pageId.slice(0, 8)}) was still listed ${String(milliseconds / 1000)} s after the window deactivated: the editor lists ${String(listedCount)} pages`;
}

/**
 * Waits until the page `pageId` of window `window`, the one it remembered, has left the editor's list, so that a row that
 * goes on after a close does not find the closed window's page beside its own. It waits on that page and no other, so a
 * window that opens or closes meanwhile neither ends the wait early nor holds it. It gives `left` when the page is gone, or
 * when the list cannot be read, since nothing can be told; and, after `milliseconds`, `stayed` with the text that names the
 * window, the page and the list's size, and the list itself: the caller tells them, and the close goes on, since a page
 * that lingers is not something a close can end.
 */
export async function waitUntilPageLeft(
  window: string,
  pageId: string,
  read: () => Promise<readonly DebugTarget[] | undefined>,
  milliseconds: number,
  pause: (milliseconds: number) => Promise<void>,
): Promise<
  | {state: 'left'}
  | {state: 'stayed'; note: string; listed: readonly DebugTarget[]}
> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const listed = await read();
    if (listed?.some(page => page.id === pageId) !== true) {
      return {state: 'left'};
    }
    if (Date.now() > deadline) {
      return {
        state: 'stayed',
        note: lingeringPageNote(window, pageId, listed.length, milliseconds),
        listed,
      };
    }
    await pause(250);
  }
}

/**
 * The page a window added to the editor's list: the one page of `after` that `before` did not list, among the pages that
 * are windows. Nothing when there is none yet, or when several are new, since then none can be told to be the window's.
 */
export function newPageAmong(
  before: readonly DebugTarget[],
  after: readonly DebugTarget[],
): DebugTarget | undefined {
  const known = new Set(before.map(page => page.id));
  const added = after.filter(
    page => page.type === 'page' && !known.has(page.id),
  );
  return added.length === 1 ? added[0] : undefined;
}

/** What one close of a window ended with: its page gone, or still listed with the note and the list that say so. */
export type CloseAttempt =
  | {state: 'left'}
  | {state: 'stayed'; note: string; listed: readonly DebugTarget[]};

/** The end of a close that may be sent again: the last attempt, how many were made and the note of each that left the page. */
export interface ClosedOutcome {
  last: CloseAttempt;
  tried: number;
  notes: string[];
}

/**
 * Makes `attempt` (a close of the window and the wait for its page) until the page has left the editor's list, at most
 * `attempts` times, and sends the close again only while the window is open: a close that met the window's own reload
 * (it deactivated and came back on the same page, as a window that reopens as the local folder does) is withdrawn with the
 * deactivation, and the window stays listed until a close reaches the agent it came back with. A window that is not open
 * has nothing to send a close to, so a page that stays then ends the closes.
 */
export async function closeUntilGone(
  attempt: () => Promise<CloseAttempt>,
  windowOpen: () => boolean,
  attempts: number,
): Promise<ClosedOutcome> {
  const notes: string[] = [];
  let last: CloseAttempt = {state: 'left'};
  let tried = 0;
  while (tried < attempts) {
    last = await attempt();
    tried += 1;
    if (last.state === 'left') {
      break;
    }
    notes.push(last.note);
    if (!windowOpen()) {
      break;
    }
  }
  return {last, tried, notes};
}
