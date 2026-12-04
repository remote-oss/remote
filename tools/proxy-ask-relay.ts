/**
 * @fileoverview The ProxyCommand of the acceptance host `proxy-ask-terminal` on a Windows client, which has no `bash` with
 * `/dev/tty` and `/dev/tcp`: it asks `Proceed? ` on the console of the terminal it runs in, waits for the line the user
 * types there, and relays its standard input and output to the host's port.
 *
 *     node tools/proxy-ask-relay.ts <port>
 *
 * The console is `\\.\CONOUT$` and `\\.\CONIN$` (Node opens the bare names as files of the working folder); `PROXY_ASK_OUTPUT` and `PROXY_ASK_INPUT` name other files for the rows that run
 * it where there is no console.
 */

import {closeSync, openSync, readSync, writeSync} from 'node:fs';
import {createConnection} from 'node:net';
import {isMainModule} from './repository.ts';

/** The prompt, as the bash form of the ProxyCommand writes it. */
export const PROMPT = 'Proceed? ';

/** Writes the prompt to `output` and reads a line from `input`, one byte at a time, up to a carriage return or a line feed. */
export function askLine(input: number, output: number): string {
  writeSync(output, PROMPT);
  const byte = Buffer.alloc(1);
  let line = '';
  while (readSync(input, byte, 0, 1, null) === 1) {
    const text = byte.toString('latin1');
    if (text === '\r' || text === '\n') {
      break;
    }
    line += text;
  }
  return line;
}

/** Asks on the console, then relays the standard input and output of the process to `127.0.0.1:port`. */
function relay(port: number): void {
  const output = openSync(
    process.env.PROXY_ASK_OUTPUT ?? '\\\\.\\CONOUT$',
    'w',
  );
  const input = openSync(process.env.PROXY_ASK_INPUT ?? '\\\\.\\CONIN$', 'r');
  askLine(input, output);
  closeSync(input);
  closeSync(output);
  const socket = createConnection({host: '127.0.0.1', port});
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  socket.on('close', () => {
    process.exit(0);
  });
}

if (isMainModule(import.meta.url)) {
  relay(Number(process.argv[2]));
}
