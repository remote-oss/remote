import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {askLine, PROMPT} from './proxy-ask-relay.ts';

describe('the Windows ProxyCommand that asks on the console (card #3856)', function () {
  this.timeout(30_000);

  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'proxy-ask-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('writes the prompt and reads the line up to a carriage return or a line feed, and no further', () => {
    const lines = ['y\r\nrest', 'yes\nrest'].map(typed => {
      const inputFile = path.join(folder, 'input');
      const outputFile = path.join(folder, 'output');
      writeFileSync(inputFile, typed);
      writeFileSync(outputFile, '');
      const line = askLine(openSync(inputFile, 'r'), openSync(outputFile, 'w'));
      return [line, readFileSync(outputFile, 'utf8')];
    });
    deepStrictEqual(lines, [
      ['y', PROMPT],
      ['yes', PROMPT],
    ]);
  });

  it('asks before it connects, then relays what ssh sends to the port and what the port answers back', async () => {
    const received: string[] = [];
    const taken: Array<Promise<void>> = [];
    const server = createServer(socket => {
      // The relay is killed below, and a client that is killed resets its connection on a Windows machine: the reset
      // ends this connection, and the row waits for that end before it finishes.
      taken.push(
        new Promise<void>(resolve => {
          socket.once('close', () => {
            resolve();
          });
        }),
      );
      socket.on('error', () => {
        socket.destroy();
      });
      socket.on('data', data => {
        received.push(data.toString());
        socket.write(`echo:${data.toString()}`);
      });
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as {port: number}).port;
    const inputFile = path.join(folder, 'input');
    const outputFile = path.join(folder, 'output');
    writeFileSync(inputFile, 'y\r\n');
    writeFileSync(outputFile, '');
    const child = spawn(
      process.execPath,
      [path.join(import.meta.dirname, 'proxy-ask-relay.ts'), String(port)],
      {
        env: {
          ...process.env,
          PROXY_ASK_INPUT: inputFile,
          PROXY_ASK_OUTPUT: outputFile,
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    );
    let answered = '';
    child.stdout.on('data', (data: Buffer) => {
      answered += data.toString();
    });
    child.stdin.write('hello');
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (answered.includes('echo:hello')) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    });
    child.kill();
    await Promise.all(taken);
    await new Promise<void>(resolve => {
      server.close(() => {
        resolve();
      });
    });
    deepStrictEqual(
      [readFileSync(outputFile, 'utf8'), received, answered],
      [PROMPT, ['hello'], 'echo:hello'],
    );
  });
});
