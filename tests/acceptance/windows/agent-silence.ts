/**
 * @fileoverview What a window that stops accepting shows at the timeout of a read it did not answer (#3734): the
 * lines of each of its logs since its last event, and the sentence of the window's state — its window on the
 * editor's page list or the display, with its title, its extension host running or gone, and the tails of its
 * main-process and extension-host logs — with which a window that closed, crashed or reloaded is told apart from an
 * agent that stopped polling.
 */

/** The lines of `text` from `since` (a time in milliseconds) on: a line's leading time is the one it is read from, and a line with no such time is kept. */
export function logLinesSince(text: string, since: number): string[] {
  const stamp = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) /;
  return text.split('\n').filter(line => {
    const match = stamp.exec(line);
    const time = match === null ? undefined : match[0];
    return time === undefined || new Date(time).getTime() >= since;
  });
}

/** The window part of the sentence, as its read gives it: the editor's page list when it was read, the display otherwise, and neither when neither could be read. */
export interface WindowPartRead {
  /** Which source listed the window's windows: the editor's page list, the display, or neither. */
  source: 'page' | 'display' | 'none';
  /** The title the source listed for the window, when it listed one. */
  title: string | undefined;
  /** Whether the window remembered a page its list no longer holds. */
  rememberedGone: boolean;
  /** The pages the editor lists, when its list was read and the window remembered no page. */
  pages: number | undefined;
  /** The display's windows, as the readout says them, when none holds the window's name. */
  others: string | undefined;
}

/** What a read of a silent window gives the sentence: each part when it was readable, and nothing when it was not. */
export interface SilentStateReads {
  name: string;
  /** The last event the window's agent reported, and the time the sentence is made. */
  last: {event: string; time: number} | undefined;
  /** The window and its title, from the editor's page list or the display. */
  window: WindowPartRead;
  /** The process the window recorded, live or gone, or none when it recorded no process. */
  process: {processId: number; live: boolean} | undefined;
  /** The tail of each log since the last event, or none when it could not be read. */
  mainLog: string | undefined;
  exthostLog: string | undefined;
  now: number;
}

/**
 * The sentence a window whose agent accepted nothing after its last event gives at the read's timeout (#3734): its
 * last event, its window and title, its extension host, and the tail of each log since its last event. Each part that
 * could not be read is told in its place.
 */
export function silentStateOf(reads: SilentStateReads): string {
  const last =
    reads.last === undefined
      ? 'it recorded no agent event'
      : `its last event was ${reads.last.event} ${String(Math.max(0, Math.round((reads.now - reads.last.time) / 1000)))} s ago`;
  const window =
    reads.window.source === 'page'
      ? reads.window.rememberedGone
        ? 'its remembered page is no longer listed'
        : reads.window.title === undefined
          ? `its page is not remembered; the editor lists ${String(reads.window.pages)} pages`
          : `its page "${reads.window.title}" is listed`
      : reads.window.source === 'display'
        ? reads.window.title === undefined
          ? `the display lists no window of its name; the display's windows: ${reads.window.others ?? 'no windows'}`
          : `the display lists its window titled "${reads.window.title}"`
        : `the editor's list and the display could not be read`;
  const process =
    reads.process === undefined
      ? 'it recorded no extension host'
      : `its extension host ${String(reads.process.processId)} ${reads.process.live ? 'runs' : 'is gone'}`;
  function logOf(what: string, lines: string | undefined): string {
    return lines === undefined
      ? `the ${what} could not be read`
      : lines === ''
        ? `the ${what} has nothing since the last event`
        : `the ${what} since the last event: ${lines}`;
  }
  return `window ${reads.name}: ${last}; ${window}; ${process}; ${logOf(
    'main-process log',
    reads.mainLog,
  )}; ${logOf('extension-host log', reads.exthostLog)}`;
}
