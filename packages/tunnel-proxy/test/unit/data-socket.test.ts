import {deepStrictEqual} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough, Duplex} from 'node:stream';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';
import {DataSocket} from '../../src/data-socket.ts';

/** A stream the proxy would hand out, and the bytes the window wrote into it. */
function promised(): {
  stream: Duplex;
  written: PassThrough;
  answer: PassThrough;
} {
  const written = new PassThrough();
  const answer = new PassThrough();
  return {
    stream: Duplex.from({readable: answer, writable: written}),
    written,
    answer,
  };
}

/**
 * Where a data socket named `name` listens: a socket file in `folder`, or on Windows a named pipe of its own, as the
 * proxy's client names one (a socket file path on Windows is refused with EACCES).
 */
function addressOf(folder: string, name: string): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\${name}-${randomBytes(4).toString('hex')}`
    : path.join(folder, `${name}.sock`);
}

describe("the proxy's data socket", () => {
  let folder: string;
  let socket: DataSocket;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'rtd-'));
    socket = await DataSocket.listen(
      addressOf(folder, 'rtd-test'),
      process.platform,
    );
  });

  afterEach(async () => {
    await socket.close();
    await rm(folder, {recursive: true, force: true});
  });

  it('joins a connection that writes a live ticket to its stream both ways, bytes after the ticket included', async () => {
    const {stream, written, answer} = promised();
    const ticket = socket.issue(stream);
    const window = connect(socket.address);
    window.write(`${ticket}\nhello`);
    const [first] = (await once(written, 'data')) as [Buffer];
    answer.write('back');
    const [second] = (await once(window, 'data')) as [Buffer];
    window.destroy();
    deepStrictEqual([first.toString(), second.toString()], ['hello', 'back']);
  });

  it('closes a connection whose ticket is unknown, used already, or too long a line', async () => {
    const {stream} = promised();
    const ticket = socket.issue(stream);
    const used = connect(socket.address);
    used.write(`${ticket}\n`);
    await once(used, 'connect');
    const ends: boolean[] = [];
    for (const line of [
      `${'ab'.repeat(32)}\n`,
      `${ticket}\n`,
      'x'.repeat(70),
    ]) {
      const window = connect(socket.address);
      window.write(line);
      await once(window, 'close');
      ends.push(true);
    }
    used.destroy();
    deepStrictEqual(ends, [true, true, true]);
  });

  it('destroys a stream whose ticket lapses unused, and its ticket then serves nobody', async () => {
    const quick = await DataSocket.listen(
      addressOf(folder, 'rtd-quick'),
      process.platform,
      50,
    );
    const {stream} = promised();
    const ticket = quick.issue(stream);
    await new Promise(resolve => setTimeout(resolve, 150));
    const window = connect(quick.address);
    window.write(`${ticket}\n`);
    await once(window, 'close');
    await quick.close();
    deepStrictEqual(stream.destroyed, true);
  });

  it('keeps a stream joined in time past its ticket’s lifetime', async () => {
    const quick = await DataSocket.listen(
      addressOf(folder, 'rtd-kept'),
      process.platform,
      50,
    );
    const {stream, written, answer} = promised();
    const ticket = quick.issue(stream);
    const window = connect(quick.address);
    window.write(`${ticket}\nfirst`);
    await once(written, 'data');
    await new Promise(resolve => setTimeout(resolve, 150));
    answer.write('later');
    const [later] = (await once(window, 'data')) as [Buffer];
    const alive = !stream.destroyed;
    window.destroy();
    await quick.close();
    deepStrictEqual([alive, later.toString()], [true, 'later']);
  });

  it('issues each stream a ticket of 32 random bytes as 64 hex digits, never the same twice', () => {
    const tickets = [promised(), promised()].map(each =>
      socket.issue(each.stream),
    );
    deepStrictEqual(
      [
        tickets.every(ticket => /^[0-9a-f]{64}$/.test(ticket)),
        tickets[0] !== tickets[1],
      ],
      [true, true],
    );
  });

  it('destroys the streams still waiting when it closes', async () => {
    const {stream} = promised();
    socket.issue(stream);
    await socket.close();
    socket = await DataSocket.listen(
      addressOf(folder, 'rtd-again'),
      process.platform,
    );
    deepStrictEqual(stream.destroyed, true);
  });
});

/** The row over the mode of a socket file, which a named pipe, the data socket on Windows, has none of (ADR draft detached-helper, point 6). */
describePosixClientPaths("the mode of the proxy's data socket file", () => {
  it('is a socket only its owner may use', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'rtd-mode-'));
    const socket = await DataSocket.listen(
      path.join(folder, 'rtd-mode.sock'),
      'linux',
    );
    const mode = (await stat(socket.address)).mode & 0o777;
    await socket.close();
    await rm(folder, {recursive: true, force: true});
    deepStrictEqual(mode, 0o600);
  });
});
