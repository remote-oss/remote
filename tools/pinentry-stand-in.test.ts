import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  askedFileOf,
  releasedPinentry,
  writtenPinentry,
} from '../tests/acceptance/windows/pinentry-stand-in.ts';
import {describeHostScriptRuns} from './platform-scope.ts';

/** What the program `program` prints for each of `lines` it is sent, waiting `milliseconds` after the last. */
function answersTo(
  program: string,
  lines: string[],
  milliseconds: number,
): Promise<{output: string; running: boolean}> {
  return new Promise(resolve => {
    const child = spawn('sh', [program]);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    for (const line of lines) {
      child.stdin.write(`${line}\n`);
    }
    setTimeout(() => {
      const running = child.exitCode === null && child.signalCode === null;
      child.kill('SIGKILL');
      resolve({output, running});
    }, milliseconds);
  });
}

describeHostScriptRuns(
  'the host pinentry stand-in of the GnuPG rows (card #5821)',
  () => {
    let folder = '';
    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'pinentry-'));
    });
    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    it('F-1004 AC-10: it greets, answers OK to a command, and ends on BYE without a file', async () => {
      const done = await answersTo(
        writtenPinentry(folder),
        ['OPTION ttyname=x', 'SETDESC d', 'BYE'],
        500,
      );
      deepStrictEqual(
        [done.output, done.running, existsSync(askedFileOf(folder))],
        [
          'OK Pleased to meet you\nOK\nOK\nOK closing connection\n',
          false,
          false,
        ],
      );
    });

    it('F-1004 AC-10: on GETPIN it writes its file, says nothing more and stays running', async () => {
      const done = await answersTo(
        writtenPinentry(folder),
        ['SETDESC d', 'GETPIN', 'BYE'],
        700,
      );
      deepStrictEqual(
        [done.output, done.running, readFileSync(askedFileOf(folder), 'utf8')],
        ['OK Pleased to meet you\nOK\n', true, 'GETPIN received\n'],
      );
    });

    it('F-1004 AC-10: once the release file exists, a program that waited for a passphrase ends', async () => {
      const program = writtenPinentry(folder);
      releasedPinentry(folder);
      const done = await answersTo(program, ['GETPIN'], 1500);
      deepStrictEqual(
        [done.output, done.running, readFileSync(askedFileOf(folder), 'utf8')],
        ['OK Pleased to meet you\n', false, 'GETPIN received\n'],
      );
    });
  },
);
