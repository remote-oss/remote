import type {TerminalSize} from './cli-host.ts';
import {onEachSpawn} from './pty-spawn.ts';

interface Resizable {
  resize: (columns: number, rows: number) => unknown;
  onExit: (listener: () => void) => unknown;
}

function isResizable(terminal: unknown): terminal is Resizable {
  return (
    typeof terminal === 'object' &&
    terminal !== null &&
    'resize' in terminal &&
    typeof terminal.resize === 'function' &&
    'onExit' in terminal &&
    typeof terminal.onExit === 'function'
  );
}

function isPositiveWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** The size a size file holds, when it holds whole positive rows and columns. */
export function terminalSizeOf(text: string): TerminalSize | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('rows' in parsed) ||
    !('columns' in parsed)
  ) {
    return undefined;
  }
  const {rows, columns} = parsed;
  return isPositiveWhole(rows) && isPositiveWhole(columns)
    ? {rows, columns}
    : undefined;
}

/** Resizes each live terminal of `ptyModule` to the size `readSize` gives, on each signal `onSignal` reports. */
export function followResizes(
  ptyModule: {spawn: (...spawnArguments: never[]) => unknown},
  readSize: () => TerminalSize | undefined,
  onSignal: (listener: () => void) => void,
): void {
  const live = new Set<Resizable>();
  onEachSpawn(ptyModule, terminal => {
    if (isResizable(terminal)) {
      live.add(terminal);
      terminal.onExit(() => {
        live.delete(terminal);
      });
    }
  });
  onSignal(() => {
    const size = readSize();
    if (size === undefined) {
      return;
    }
    for (const terminal of live) {
      try {
        terminal.resize(size.columns, size.rows);
      } catch {
        live.delete(terminal);
      }
    }
  });
}
