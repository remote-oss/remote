/**
 * @fileoverview The terminal "Dev Containers": one per window, made on the first reveal, which
 * shows the activation's log from its first line and then each line as it is written. Closed, the next reveal makes a
 * new one that replays from the start.
 */

import type {ActivationLog} from './activation-log.ts';

/** The pseudoterminal the editor runs: it is told when it opens and closes, and what it writes comes through `onDidWrite`. */
export interface LogPseudoterminal {
  onDidWrite(listener: (text: string) => void): {dispose(): void};
  open(): void;
  close(): void;
}

/** What a window gives to make a terminal and to show it. */
export interface LogTerminalPorts {
  /** Makes the terminal named `name` over `pty`, with no location passed: the editor's own setting decides. */
  createTerminal(options: {name: string; pty: LogPseudoterminal}): {
    show(preserveFocus?: boolean): void;
  };
}

/** The name of the terminal. */
export const LOG_TERMINAL_NAME = 'Dev Containers';

/** The terminal of a window's log. */
export interface LogTerminal {
  /**
   * Makes the terminal and shows it when the window has none, and shows the one it has otherwise; with `preserveFocus`
   * the terminal does not take the focus from what has it.
   */
  reveal: (preserveFocus?: boolean) => void;
}

/** Splits the text of the log file into its lines. */
function linesOf(text: string): string[] {
  return text === '' ? [] : text.replace(/\n$/u, '').split('\n');
}

/** The pseudoterminal of `log`: on open it writes the file's lines, then the lines written after, each ending `\r\n`. */
function pseudoterminalOf(
  log: ActivationLog,
  closed: () => void,
): LogPseudoterminal {
  const listeners = new Set<(text: string) => void>();
  let subscription: {dispose(): void} | undefined;
  function emit(text: string): void {
    for (const listener of listeners) {
      listener(`${text}\r\n`);
    }
  }
  return {
    onDidWrite: listener => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    open: () => {
      const arrived = new Map<number, string>();
      let replaying = true;
      subscription = log.onLine((index, text) => {
        if (replaying) {
          arrived.set(index, text);
        } else {
          emit(text);
        }
      });
      void log.text().then(text => {
        const replayed = linesOf(text);
        replayed.forEach(emit);
        for (const [index, line] of arrived) {
          if (index >= replayed.length) {
            emit(line);
          }
        }
        replaying = false;
      });
    },
    close: () => {
      subscription?.dispose();
      listeners.clear();
      closed();
    },
  };
}

/** The terminal of `log` in a window that makes terminals through `ports`. */
export function createLogTerminal(
  ports: LogTerminalPorts,
  log: ActivationLog,
): LogTerminal {
  let shown: {show(preserveFocus?: boolean): void} | undefined;
  return {
    reveal: preserveFocus => {
      shown ??= ports.createTerminal({
        name: LOG_TERMINAL_NAME,
        // eslint-disable-next-line id-length -- the editor's name for the member
        pty: pseudoterminalOf(log, () => {
          shown = undefined;
        }),
      });
      shown.show(preserveFocus === true);
    },
  };
}
