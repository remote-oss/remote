/**
 * @fileoverview The log of the WSL extension: a logger whose lines go to the terminal named "WSL", each led by its UTC
 * time in square brackets with the digits green. The terminal is created when the user asks for it, and replays
 * the lines logged before.
 */

import {
  createLogger,
  createTerminalSink,
  type EditorLogPort,
  type LogLine,
  type Logger,
} from 'lib-log';

/** The escape that makes the text after it green, and the one that ends it. */
const GREEN = '\u001b[32m';
const RESET = '\u001b[0m';

/** The UTC time of a line as `YYYY-MM-DD HH:MM:SS.mmm`, with no local time zone in it. */
function utcTimeOf(time: number): string {
  return new Date(time).toISOString().replace('T', ' ').replace('Z', '');
}

/**
 * The text of a line in the WSL terminal: the time in square brackets, its digits and separators green and the
 * brackets not, then the dotted scope with a colon when there is one, then the message. The scope and the message are
 * escaped, so that nothing a line holds can draw into the terminal; the green is the painter's own.
 */
export function paintWslLine(
  line: LogLine,
  escape: (text: string) => string,
): string {
  const scope = line.scope.join('.');
  return `[${GREEN}${utcTimeOf(line.time)}${RESET}] ${scope === '' ? '' : `${escape(scope)}: `}${escape(line.message)}`;
}

/** The log of the extension and what shows it. */
export interface WslLog {
  /** Where the extension logs. */
  logger: Logger;
  /** Shows the terminal, creating it when there is none, so that at most one exists. */
  reveal(preserveFocus: boolean): void;
  /** Closes the terminal the log made. */
  dispose(): void;
}

/** A log whose terminal is called `terminalName`, over the editor's terminals `port`, stamped by `clock`. */
export function wslLogOf(
  port: EditorLogPort,
  terminalName: string,
  clock?: () => number,
): WslLog {
  const sink = createTerminalSink(port, terminalName, paintWslLine);
  return {
    logger: createLogger(sink, {
      minimumLevel: () => 'info',
      ...(clock === undefined ? {} : {clock}),
    }),
    reveal: preserveFocus => {
      sink.show(preserveFocus);
    },
    dispose: () => {
      sink.dispose();
    },
  };
}
