import {deepStrictEqual} from 'node:assert';
import type {TerminalSize} from '../../src/cli/cli-host.ts';
import {followResizes, terminalSizeOf} from '../../src/cli/pty-resize.ts';

interface FakeTerminal {
  resize: (columns: number, rows: number) => void;
  onExit: (listener: () => void) => void;
  exit: () => void;
}

function fakeTerminal(
  name: string,
  calls: string[],
  fails = false,
): FakeTerminal {
  const exitListeners: Array<() => void> = [];
  return {
    resize: (columns, rows) => {
      if (fails) {
        throw new Error('gone');
      }
      calls.push(`${name} ${String(columns)}x${String(rows)}`);
    },
    onExit: listener => {
      exitListeners.push(listener);
    },
    exit: () => {
      exitListeners.forEach(listener => {
        listener();
      });
    },
  };
}

function followed(
  terminals: unknown[],
  size: () => TerminalSize | undefined,
): {spawn: () => unknown; signal: () => void} {
  const queue = [...terminals];
  const ptyModule = {spawn: (): unknown => queue.shift()};
  const listeners: Array<() => void> = [];
  followResizes(ptyModule, size, listener => {
    listeners.push(listener);
  });
  return {
    spawn: () => ptyModule.spawn(),
    signal: () => {
      listeners.forEach(listener => {
        listener();
      });
    },
  };
}

describe('the resizes of the lifecycle ptys (ADR-0011 amendment 4)', () => {
  it('ADR-0011 amendment 4: a signal resizes each live terminal to the size read, and an ended one no longer', () => {
    const calls: string[] = [];
    const first = fakeTerminal('first', calls);
    const second = fakeTerminal('second', calls);
    const terminals = followed([first, second], () => ({
      rows: 30,
      columns: 100,
    }));
    terminals.spawn();
    terminals.spawn();
    terminals.signal();
    first.exit();
    terminals.signal();
    deepStrictEqual(calls, ['first 100x30', 'second 100x30', 'second 100x30']);
  });

  it('ADR-0011 amendment 4: a terminal whose resize throws is dropped, and the others still resize', () => {
    const calls: string[] = [];
    const broken = fakeTerminal('broken', calls, true);
    const kept = fakeTerminal('kept', calls);
    const terminals = followed([broken, kept], () => ({rows: 24, columns: 80}));
    terminals.spawn();
    terminals.spawn();
    terminals.signal();
    terminals.signal();
    deepStrictEqual(calls, ['kept 80x24', 'kept 80x24']);
  });

  it('ADR-0011 amendment 4: no size read resizes nothing, and a spawn that gives no terminal is passed on untracked', () => {
    const calls: string[] = [];
    const terminal = fakeTerminal('terminal', calls);
    const terminals = followed(
      [terminal, 'not a terminal', null],
      () => undefined,
    );
    const spawned = [terminals.spawn(), terminals.spawn(), terminals.spawn()];
    terminals.signal();
    deepStrictEqual([spawned, calls], [[terminal, 'not a terminal', null], []]);
  });

  it('ADR-0011 amendment 4: a size is whole positive rows and columns, and anything else is none', () => {
    deepStrictEqual(
      [
        terminalSizeOf('{"rows": 30, "columns": 100}'),
        terminalSizeOf('not json'),
        terminalSizeOf('null'),
        terminalSizeOf('{"rows": 30}'),
        terminalSizeOf('{"rows": 0, "columns": 100}'),
        terminalSizeOf('{"rows": 30, "columns": 1.5}'),
      ],
      [
        {rows: 30, columns: 100},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});
