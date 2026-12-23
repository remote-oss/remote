import {deepStrictEqual, strictEqual} from 'node:assert';
import {
  createTerminalSink,
  defaultFormat,
  type LogLine,
} from '../../src/index.ts';
import {FakeEditorPort} from '../../src/testing/fake-editor-port.ts';

/** The terminals a port created, each named and carrying its written text and its reveals. */
function terminalsOf(
  port: FakeEditorPort,
): Array<{name: string; text: string[]; shown: boolean[]}> {
  return port.terminals.map(terminal => ({
    name: terminal.name,
    text: terminal.writtenText,
    shown: terminal.shown,
  }));
}

const FIRST: LogLine = {level: 'info', scope: [], message: 'first', time: 0};
const SECOND: LogLine = {level: 'info', scope: [], message: 'second', time: 0};
const THIRD: LogLine = {level: 'warn', scope: [], message: 'third', time: 0};

/** A line as the default painter writes it, with its line end. */
function written(line: LogLine): string {
  return `${defaultFormat(line)}\r\n`;
}

describe('terminal sink (card log-02 table, amended by card #5631)', () => {
  it('two writes, no show -> createTerminalWriter not called', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.write(FIRST);
    sink.write(SECOND);
    strictEqual(port.terminals.length, 0);
  });

  it('two writes, then show() -> one terminal named WSL gets the two lines in order, each followed by \\r\\n, and is revealed with focus', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.write(FIRST);
    sink.write(SECOND);
    sink.show();
    deepStrictEqual(terminalsOf(port), [
      {name: 'WSL', text: [written(FIRST), written(SECOND)], shown: [false]},
    ]);
  });

  it('show(true) on creation reveals the terminal without taking focus', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.show(true);
    deepStrictEqual(terminalsOf(port), [
      {name: 'WSL', text: [], shown: [true]},
    ]);
  });

  it('a message with a C1 control written before show() and another after it -> the replay and the stream both carry the escaped text, then \\r\\n', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    const before: LogLine = {...FIRST, message: 'h\u009b'};
    sink.write(before);
    sink.show();
    sink.write({...before});
    const escaped = `${defaultFormat({...FIRST, message: 'h\\u{9b}'})}\r\n`;
    deepStrictEqual(port.terminals.at(0)?.writtenText, [escaped, escaped]);
  });

  it('a write after show() -> streamed at once: one more write call', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.write(FIRST);
    sink.write(SECOND);
    sink.show();
    sink.write(THIRD);
    deepStrictEqual(port.terminals.at(0)?.writtenText, [
      written(FIRST),
      written(SECOND),
      written(THIRD),
    ]);
  });

  it('the buffer is replayed once: after a close, a line written while no terminal exists is dropped, and the next show creates an empty terminal that later lines stream into', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.write(FIRST);
    sink.write(SECOND);
    sink.show();
    port.closeLatestTerminal();
    sink.write(THIRD);
    sink.show();
    sink.write(FIRST);
    deepStrictEqual(terminalsOf(port), [
      {name: 'WSL', text: [written(FIRST), written(SECOND)], shown: [false]},
      {name: 'WSL', text: [written(FIRST)], shown: [false]},
    ]);
  });

  it('show() while a terminal exists reveals it with the focus flag and creates none', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.show();
    sink.show(true);
    sink.show(false);
    deepStrictEqual(terminalsOf(port), [
      {name: 'WSL', text: [], shown: [false, true, false]},
    ]);
  });

  it('a close listener of a terminal that was already replaced does not drop the new one', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.show();
    const stale = port.terminals.at(0)?.closeListeners.slice() ?? [];
    port.closeLatestTerminal();
    sink.show();
    for (const listener of stale) {
      listener();
    }
    sink.show();
    strictEqual(port.terminals.length, 2);
  });

  it('two writes, show(), dispose() -> terminal dispose called once; the lines were replayed once and are not kept; show() after dispose creates an empty terminal', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.write(FIRST);
    sink.write(SECOND);
    sink.show();
    sink.dispose();
    sink.show();
    deepStrictEqual(
      port.terminals.map(terminal => ({
        name: terminal.name,
        text: terminal.writtenText,
        disposed: terminal.disposeCalls,
      })),
      [
        {name: 'WSL', text: [written(FIRST), written(SECOND)], disposed: 1},
        {name: 'WSL', text: [], disposed: 0},
      ],
    );
  });

  it('dispose() with no terminal does nothing', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.dispose();
    strictEqual(port.terminals.length, 0);
  });

  it('paint gets the line and the escape function; its text is written as it returns it, so its own escapes stay, and what it escapes is escaped', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(
      port,
      'WSL',
      (line, escape) => `\u001b[32m${escape(line.message)}\u001b[0m`,
    );
    sink.show();
    sink.write({...FIRST, message: 'a\u001bb'});
    deepStrictEqual(port.terminals.at(0)?.writtenText, [
      '\u001b[32ma\\u{1b}b\u001b[0m\r\n',
    ]);
  });

  it('the default paint escapes the controls of the whole default format', () => {
    const port = new FakeEditorPort();
    const sink = createTerminalSink(port, 'WSL');
    sink.show();
    sink.write({...FIRST, message: 'x\u001by'});
    deepStrictEqual(port.terminals.at(0)?.writtenText, [
      `${defaultFormat({...FIRST, message: 'x\\u{1b}y'})}\r\n`,
    ]);
  });
});
