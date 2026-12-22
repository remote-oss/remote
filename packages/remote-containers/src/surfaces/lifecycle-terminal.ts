/**
 * @fileoverview The "Configuring..." terminal and the progress entry of the lifecycle commands: what C7 hands the
 * presenter becomes terminal text, which opens on the first output and waits for a key once the run has ended, and
 * the progress entry shows from the background's first output. A `logOnly` run (an attached container's) shows the
 * progress entry alone: its output opens no terminal and reveals nothing. Each run has its own terminal and state.
 */

import type {StdinPresentation, TerminalSize} from '../cli/cli-host.ts';
import type {CliEvent} from '../cli/cli-lines.ts';
import type {
  BackgroundDisplay,
  LifecyclePresenter,
} from '../lifecycle/container-lifecycle.ts';
import {lifecycleTextOf} from '../lifecycle/lifecycle-text.ts';
import type {Translate} from './engine-dialogs.ts';

/** The English templates of the lifecycle commands' surfaces. */
const LIFECYCLE_TEMPLATES = {
  S086: 'Configuring...',
  S085: 'Configuring Dev Container (show log)',
  S153: 'Done. Press any key to close the terminal.',
} as const;

const BOLD = '\u001b[1m';
const RESET = '\u001b[0m';

const ESCAPE = '\u001b';

/** A terminal the editor shows. */
interface OpenTerminal {
  write(text: string): void;
  close(): void;
}

/** The size a run gets before any terminal has reported one: `node-pty`'s own default. */
const DEFAULT_SIZE: TerminalSize = {rows: 24, columns: 80};

/** What the presenter needs of the editor's terminals. */
export interface TerminalPort {
  /**
   * Creates and shows the terminal named `name`, focused; `onInput` gets each key; `onClosed` fires when the user
   * closes it; `onDimensions` gets its size when it opens and on each change.
   */
  open(
    name: string,
    onInput: (data: string) => void,
    onClosed: () => void,
    onDimensions: (size: TerminalSize) => void,
  ): OpenTerminal;
}

/** What the presenter needs of the editor's window progress. */
export interface StatusProgressPort {
  /** Shows `title` as window progress until the returned function is called. */
  show(title: string): () => void;
}

/** One run's terminal, its waiting text, and what the run has reached. */
interface Run {
  open: OpenTerminal | undefined;
  waiting: string[];
  closedByUser: boolean;
  background: boolean;
  /** Where the background run's output shows; a `logOnly` run opens no terminal. */
  display: BackgroundDisplay;
  hideProgress: (() => void) | undefined;
  finished: boolean;
  /** The writer for the run's CLI stdin, when the run has one; a key typed in the run's terminal goes to it. */
  stdin: ((data: string) => void) | undefined;
  /** The line the run's terminal is typing; Enter ends it and hands it, with its CR, to the run's stdin. */
  line: string;
  /** An Escape the run saw alone, whose next byte will say whether it opens a key sequence. */
  pendingEscape: boolean;
  /** The run is inside a key sequence (an Escape and its opener); its bytes are not the line's. */
  inSequence: boolean;
  /** How the run's input is presented: an `echoed` run's reader echoes the keys, so the terminal only forwards them. */
  presentation: StdinPresentation;
  pending: string[];
  resize: ((size: TerminalSize) => void) | undefined;
}

function newRun(): Run {
  return {
    open: undefined,
    waiting: [],
    closedByUser: false,
    background: false,
    display: 'terminal',
    hideProgress: undefined,
    finished: false,
    stdin: undefined,
    line: '',
    pendingEscape: false,
    inSequence: false,
    presentation: 'plain',
    pending: [],
    resize: undefined,
  };
}

/** The presenter of the lifecycle commands over a terminal and window progress. */
export function lifecyclePresenterOf(
  terminal: TerminalPort,
  progress: StatusProgressPort,
  translate: Translate,
): LifecyclePresenter {
  let latest = newRun();
  let size = DEFAULT_SIZE;

  /** The run now, or a new one once the last has ended. */
  function current(): Run {
    if (latest.finished) {
      latest = newRun();
    }
    return latest;
  }

  function typed(own: Run, data: string): void {
    if (own.finished) {
      own.open?.close();
      own.open = undefined;
      return;
    }
    const {stdin} = own;
    if (stdin === undefined) {
      own.pending.push(data);
      return;
    }
    // A key of the run. An `echoed` run's reader is a TTY: it echoes the typed keys and edits the line itself,
    // so the terminal only forwards them. A `plain` run's reader is a pipe that neither echoes nor edits, so
    // the terminal takes the TTY driver's line jobs: it echoes the printable keys and the tab, it edits the
    // run's line on backspace, and it hands the child the line as a whole when Enter ends it. An Escape is the
    // child's own key until a '[' or an 'O' follows it and opens a key sequence, whose bytes are the driver's.
    if (own.presentation === 'echoed') {
      stdin(data);
      return;
    }
    for (const character of data) {
      // Every key the run classifies is below the surrogate range, so the character's first code unit decides as its code point would.
      const code = character.charCodeAt(0);
      if (own.inSequence) {
        // The rest of a key sequence, to its final byte.
        if (code >= 0x40 && code <= 0x7e) {
          own.inSequence = false;
        }
        continue;
      }
      if (own.pendingEscape) {
        // The byte after an Escape: a '[' or an 'O' opens a key sequence, otherwise the Escape was lone and
        // goes raw, and this byte is read as its own.
        own.pendingEscape = false;
        if (code === 0x5b || code === 0x4f) {
          own.inSequence = true;
          continue;
        }
        stdin(ESCAPE);
      }
      if (code === 0x1b) {
        // An Escape that may open a key sequence: its next byte says whether it does.
        own.pendingEscape = true;
        continue;
      }
      if (code === 0x0d || code === 0x0a) {
        own.open?.write('\r\n');
        stdin(`${own.line}\r`);
        own.line = '';
        continue;
      }
      if (code === 0x7f || code === 0x08) {
        // Backspace: the last character of the line comes off it, and its echo goes with it.
        if (own.line.length > 0) {
          // A code unit past 0xdc00 is a low surrogate, and so only ever closes an astral character.
          const lastUnit = own.line.charCodeAt(own.line.length - 1);
          own.line = own.line.slice(
            0,
            own.line.length - (lastUnit >= 0xdc00 ? 2 : 1),
          );
          own.open?.write('\u0008 \u0008');
        }
        continue;
      }
      if (code >= 0x20 || code === 0x09) {
        own.open?.write(character);
        own.line += character;
        continue;
      }
      // A control key of its own (a Ctrl+C of the run) reaches the child raw, as a pipe has no line discipline.
      stdin(character);
    }
  }

  function opened(own: Run): OpenTerminal {
    own.open ??= terminal.open(
      translate(LIFECYCLE_TEMPLATES.S086),
      data => {
        typed(own, data);
      },
      () => {
        own.open = undefined;
        own.closedByUser = true;
      },
      reported => {
        size = reported;
        own.resize?.(reported);
      },
    );
    return own.open;
  }

  function output(
    event: Extract<CliEvent, {kind: 'log'}>,
    runStart: number,
  ): void {
    const own = current();
    if (own.background && own.hideProgress === undefined) {
      own.hideProgress = progress.show(translate(LIFECYCLE_TEMPLATES.S085));
    }
    if (own.closedByUser || own.display === 'logOnly') {
      return;
    }
    const text = lifecycleTextOf(event, runStart);
    if (
      own.open === undefined &&
      event.type !== 'raw' &&
      event.type !== 'start'
    ) {
      own.waiting.push(text);
      return;
    }
    opened(own).write(own.waiting.splice(0).join('') + text);
  }

  return {
    output,
    backgroundStarted: display => {
      const own = current();
      own.background = true;
      own.display = display;
    },
    ended: () => {
      const own = current();
      own.finished = true;
      own.hideProgress?.();
      own.hideProgress = undefined;
      own.open?.write(
        `\r\n${BOLD}${translate(LIFECYCLE_TEMPLATES.S153)}${RESET}`,
      );
    },
    attachStdin: (write, presentation, resize) => {
      const own = current();
      own.stdin = write;
      own.presentation = presentation;
      own.resize = resize;
      for (const data of own.pending.splice(0)) {
        typed(own, data);
      }
    },
    terminalSize: () => size,
  };
}
