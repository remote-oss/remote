import {deepStrictEqual} from 'node:assert';
import {readHangupAsSuccess} from '../../src/programs/pty-hangup.ts';

/** What a fake terminal's exit listener is given. */
interface ExitEvent {
  exitCode: number;
  signal?: number;
}

/** A fake `node-pty` terminal that can be told to exit, and that records the calls made on it. */
interface FakeTerminal {
  cols: number;
  calls: string[];
  onExit: (listener: (event: ExitEvent) => void) => {dispose: () => void};
  onData: () => string;
  write: (data: string) => string;
  resize: (columns: number, rows: number) => string;
  kill: (signal?: string) => void;
  destroy: () => void;
  exit: (event: ExitEvent) => void;
}

/** A fake terminal whose `onExit` listeners are told by `exit`. */
function fakeTerminal(): FakeTerminal {
  const listeners: Array<(event: ExitEvent) => void> = [];
  const calls: string[] = [];
  return {
    cols: 80,
    calls,
    onExit: listener => {
      listeners.push(listener);
      return {dispose: () => undefined};
    },
    onData: () => 'data',
    write: data => `wrote ${data}`,
    resize: (columns, rows) => `${String(columns)}x${String(rows)}`,
    kill: signal => {
      calls.push(`kill ${signal ?? ''}`);
    },
    destroy: () => {
      calls.push('destroy');
    },
    exit: event => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

/** What a run over a wrapped fake `node-pty` shows. */
interface Run {
  events: ExitEvent[];
  reports: string[];
  terminal: FakeTerminal;
  /** The terminal as the wrapped `spawn` gave it. */
  spawned: FakeTerminal;
}

/** What a fake `node-pty` module wrapped over `terminal` shows: its `spawn`, and the commands it reported. */
interface Wrapped {
  spawn: (...spawnArguments: unknown[]) => unknown;
  reports: string[];
}

/** A fake `node-pty` module whose `spawn` gives `terminal`, wrapped by the unit under test. */
function wrapped(terminal: unknown): Wrapped {
  const ptyModule = {spawn: (): unknown => terminal};
  const reports: string[] = [];
  readHangupAsSuccess(ptyModule, command => reports.push(command));
  return {spawn: ptyModule.spawn, reports};
}

/** Spawns `/bin/sh -c touch x` over a wrapped fake module, calls `before` on the terminal, then exits it with `event`. */
function runExit(
  event: ExitEvent,
  before: (terminal: FakeTerminal) => void = () => undefined,
): Run {
  const terminal = fakeTerminal();
  const {spawn, reports} = wrapped(terminal);
  const spawned = spawn('/bin/sh', ['-c', 'touch x'], {
    cwd: '/',
  }) as FakeTerminal;
  const events: ExitEvent[] = [];
  spawned.onExit(received => events.push(received));
  before(spawned);
  terminal.exit(event);
  return {events, reports, terminal, spawned};
}

describe('F-0415 AC-31 (c31): node-pty’s spurious hangup after exit 0 reads as success (card #4670)', () => {
  it('exit 0 with SIGHUP, with no kill or destroy called on the terminal, reaches the listener as exit 0 with signal 0', () => {
    deepStrictEqual(runExit({exitCode: 0, signal: 1}).events, [
      {exitCode: 0, signal: 0},
    ]);
  });

  it('exit 0 with SIGHUP is reported once, with the command as the CLI started it', () => {
    deepStrictEqual(runExit({exitCode: 0, signal: 1}).reports, [
      '/bin/sh -c touch x',
    ]);
  });

  it('exit 0 with SIGHUP after kill stays exit 0 with signal 1', () => {
    deepStrictEqual(
      runExit({exitCode: 0, signal: 1}, terminal => {
        terminal.kill('SIGKILL');
      }).events,
      [{exitCode: 0, signal: 1}],
    );
  });

  it('exit 0 with SIGHUP after destroy stays exit 0 with signal 1', () => {
    deepStrictEqual(
      runExit({exitCode: 0, signal: 1}, terminal => {
        terminal.destroy();
      }).events,
      [{exitCode: 0, signal: 1}],
    );
  });

  it('exit 0 with SIGHUP after kill is not reported', () => {
    deepStrictEqual(
      runExit({exitCode: 0, signal: 1}, terminal => {
        terminal.kill();
      }).reports,
      [],
    );
  });

  it('exit 0 with SIGTERM is passed on as it is, and not reported', () => {
    const outcome = runExit({exitCode: 0, signal: 15});
    deepStrictEqual(
      [outcome.events, outcome.reports],
      [[{exitCode: 0, signal: 15}], []],
    );
  });

  it('exit 7 with no signal is passed on as it is, and not reported', () => {
    const outcome = runExit({exitCode: 7, signal: 0});
    deepStrictEqual(
      [outcome.events, outcome.reports],
      [[{exitCode: 7, signal: 0}], []],
    );
  });

  it('exit 7 with SIGHUP is passed on as it is, and not reported: a non-zero exit code is never rewritten', () => {
    const outcome = runExit({exitCode: 7, signal: 1});
    deepStrictEqual(
      [outcome.events, outcome.reports],
      [[{exitCode: 7, signal: 1}], []],
    );
  });

  it('an exit with no signal is passed on as it is, and not reported', () => {
    const outcome = runExit({exitCode: 0});
    deepStrictEqual([outcome.events, outcome.reports], [[{exitCode: 0}], []]);
  });

  it('kill and destroy still reach the terminal, with their arguments', () => {
    deepStrictEqual(
      runExit({exitCode: 0, signal: 15}, terminal => {
        terminal.kill('SIGKILL');
        terminal.destroy();
      }).terminal.calls,
      ['kill SIGKILL', 'destroy'],
    );
  });

  it('the terminal’s other members pass through: cols, onData, write, resize', () => {
    const {spawned} = runExit({exitCode: 0, signal: 15});
    deepStrictEqual(
      [
        spawned.cols,
        spawned.onData(),
        spawned.write('x'),
        spawned.resize(80, 24),
      ],
      [80, 'data', 'wrote x', '80x24'],
    );
  });

  it('a terminal with no kill or destroy is wrapped without them', () => {
    const terminal = {
      onExit: (listener: (event: ExitEvent) => void) => {
        listener({exitCode: 0, signal: 1});
      },
    };
    const {spawn, reports} = wrapped(terminal);
    const events: ExitEvent[] = [];
    (spawn('/bin/true', []) as typeof terminal).onExit(event =>
      events.push(event),
    );
    deepStrictEqual(
      [events, reports],
      [[{exitCode: 0, signal: 0}], ['/bin/true']],
    );
  });

  it('a spawn that gives no object is passed on as it is', () => {
    deepStrictEqual(wrapped('plain').spawn(), 'plain');
  });

  it('a spawn with no argument list reports the program alone', () => {
    const terminal = fakeTerminal();
    const {spawn, reports} = wrapped(terminal);
    (spawn('/bin/true') as FakeTerminal).onExit(() => undefined);
    terminal.exit({exitCode: 0, signal: 1});
    deepStrictEqual(reports, ['/bin/true']);
  });
});
