import type {LogLine, Sink} from '../logger.ts';
import {escapeControls} from '../escape-controls.ts';
import type {EditorLogPort} from './editor-port.ts';
import {defaultFormat} from './channel-sink.ts';

/**
 * A sink that streams its lines, each followed by `\r\n`, to one editor terminal. Lines are kept from construction
 * until the first terminal is created, which gets them replayed once; the buffer is then dropped. While a terminal
 * exists lines stream into it; after it closes, lines written while none exists are not kept, and the next `show`
 * creates a new, empty terminal that later lines stream into. `show` reveals the terminal that exists instead of
 * creating a second one, so at most one terminal exists.
 *
 * `paint` renders a line to its text and gets the function that escapes control characters, which it applies to what
 * is untrusted: the sink does not escape the text it returns, so a painter can add escapes of its own. The default
 * escapes the whole of the default format.
 */
export function createTerminalSink(
  port: EditorLogPort,
  terminalName: string,
  paint: (line: LogLine, escape: (text: string) => string) => string = (
    line,
    escape,
  ) => escape(defaultFormat(line)),
): Sink & {show(preserveFocus?: boolean): void; dispose(): void} {
  let buffer: string[] | undefined = [];
  let writer: ReturnType<EditorLogPort['createTerminalWriter']> | undefined;

  return {
    write(line: LogLine): void {
      const text = paint(line, escapeControls);
      if (writer !== undefined) {
        writer.write(`${text}\r\n`);
      } else {
        buffer?.push(text);
      }
    },
    show(preserveFocus = false): void {
      if (writer === undefined) {
        const created = port.createTerminalWriter(terminalName);
        writer = created;
        for (const text of buffer ?? []) {
          created.write(`${text}\r\n`);
        }
        buffer = undefined;
        created.onDidClose(() => {
          if (writer === created) {
            writer = undefined;
          }
        });
      }
      writer.show(preserveFocus);
    },
    dispose(): void {
      if (writer !== undefined) {
        writer.dispose();
        writer = undefined;
      }
    },
  };
}
