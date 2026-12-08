import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, spawn, spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {connect, type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  encodeFrame,
  type Frame,
  FrameReader,
} from '../../src/relays/relay-frames.ts';
import {
  installRelayHostScript,
  RELAY_HOST_SCRIPT,
  relayHostScriptPath,
} from '../../src/relays/relay-host-script.ts';
import {RecordingChannel} from 'lib-host/testing/recording-channel';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const TEXT = new TextEncoder();

/** Waits until `check` holds, polling every 20 ms for up to 5 s. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('the relay host in the container (card containers-179)', function () {
  this.timeout(20_000);
  describeHostScriptRuns('run as the container runs it', () => {
    let folder = '';
    let host: ChildProcess;
    const frames: Frame[] = [];

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'relay-host-'));
      writeFileSync(path.join(folder, 'relay-host.js'), RELAY_HOST_SCRIPT);
      frames.length = 0;
      const reader = new FrameReader();
      host = spawn(process.execPath, [
        path.join(folder, 'relay-host.js'),
        'ssh-agent',
        'gpg',
      ]);
      host.stdout?.on('data', (chunk: Buffer) => {
        frames.push(...reader.push(new Uint8Array(chunk)).frames);
      });
    });

    afterEach(() => {
      host.kill();
      rmSync(folder, {recursive: true, force: true});
      for (const frame of frames) {
        if (frame.type === 'ready') {
          rmSync(new TextDecoder().decode(frame.payload), {
            recursive: true,
            force: true,
          });
        }
      }
    });

    /** The folder the relay host named in its ready frame. */
    function socketFolder(): string {
      const ready = frames.find(frame => frame.type === 'ready');
      return new TextDecoder().decode(ready?.payload);
    }

    it('once both its sockets listen, mode 0600 in a folder of its own, mode 0700 and the user’s, it says ready and names the folder; a connection to one is a stream of frames both ways, and its end closes the stream', async () => {
      await until(() => frames.length >= 1);
      const directory = socketFolder();
      const socketPath = path.join(directory, 'ssh-agent.sock');
      const modes = [
        directory,
        socketPath,
        path.join(directory, 'gpg.sock'),
      ].map(name => (statSync(name).mode & 0o777).toString(8));
      const owner = statSync(directory).uid === process.getuid?.();
      const client: Socket = connect(socketPath);
      const received: string[] = [];
      client.on('data', (chunk: Buffer) => received.push(chunk.toString()));
      client.write('question');
      await until(() => frames.length >= 3);
      host.stdin?.write(
        encodeFrame({type: 'data', stream: 1, payload: TEXT.encode('answer')}),
      );
      await until(() => received.length > 0);
      client.end();
      await until(() => frames.length >= 4);
      deepStrictEqual(
        {
          modes,
          owner,
          named: /^\/tmp\/remote-oss-[A-Za-z0-9]{6}$/u.test(directory),
          frames: frames
            .slice(1)
            .map(each =>
              `${each.type} ${String(each.stream)} ${new TextDecoder().decode(each.payload)}`.trim(),
            ),
          received,
        },
        {
          modes: ['700', '600', '600'],
          owner: true,
          named: true,
          frames: ['open 1 ssh-agent', 'data 1 question', 'close 1'],
          received: ['answer'],
        },
      );
    });

    it('the extension’s close ends the connection, and the end of its input ends the relay host', async () => {
      await until(() => frames.length >= 1);
      const client = connect(path.join(socketFolder(), 'ssh-agent.sock'));
      let closed = false;
      client.on('close', () => {
        closed = true;
      });
      await until(() => frames.length >= 2);
      host.stdin?.write(
        encodeFrame({type: 'close', stream: 1, payload: new Uint8Array(0)}),
      );
      await until(() => closed);
      const exited = new Promise(resolve => host.once('exit', resolve));
      host.stdin?.end();
      deepStrictEqual([closed, await exited], [true, 0]);
    });
  });

  it('the script goes in the data folder under a name that follows its text, mode 0644, given as the script’s input', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        {
          interpreter: 'posixShell',
          matches: () => true,
          lines: [],
          ending: {kind: 'exit', status: 0},
        },
      ],
    });
    const installed = await installRelayHostScript(
      channel,
      '/d',
      new AbortController().signal,
    );
    const [call] = channel.calls;
    const request = call?.operation === 'runScript' ? call.request : undefined;
    deepStrictEqual(
      [
        /^\/d\/relay-host-[0-9a-f]{12}\.js$/.test(relayHostScriptPath('/d')),
        installed,
        request?.script.includes('chmod 0644'),
        request?.input,
      ],
      [
        true,
        {kind: 'written', path: relayHostScriptPath('/d')},
        true,
        {kind: 'text', text: RELAY_HOST_SCRIPT},
      ],
    );
  });
});

describe('the relay host’s socket of its own (F-1008, card containers-184)', function () {
  this.timeout(20_000);
  describeHostScriptRuns('run as the container runs it', () => {
    let folder = '';
    let host: ChildProcess | undefined;
    let frames: Frame[] = [];

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'relay-own-'));
      writeFileSync(path.join(folder, 'relay-host.js'), RELAY_HOST_SCRIPT);
      frames = [];
    });

    afterEach(() => {
      host?.kill();
      for (const frame of frames) {
        if (frame.type === 'ready') {
          rmSync(new TextDecoder().decode(frame.payload).split('\n')[0] ?? '', {
            recursive: true,
            force: true,
          });
        }
      }
      rmSync(folder, {recursive: true, force: true});
    });

    /** The prefix of the sockets of its own: in a folder `x11` that the row may or may not make. */
    function prefix(): string {
      return path.join(folder, 'x11', 'X');
    }

    /** Runs the relay host for `kinds`; the lines of its ready frame, once it says it. */
    async function readyLines(kinds: string[]): Promise<string[]> {
      const reader = new FrameReader();
      host = spawn(process.execPath, [
        path.join(folder, 'relay-host.js'),
        ...kinds,
      ]);
      host.stdout?.on('data', (chunk: Buffer) => {
        frames.push(...reader.push(new Uint8Array(chunk)).frames);
      });
      await until(() => frames.length >= 1);
      const ready = frames.find(frame => frame.type === 'ready');
      return new TextDecoder().decode(ready?.payload).split('\n').slice(1);
    }

    /** The relay host's end, once its input ends: its exit status. */
    async function ended(): Promise<number | null> {
      const exited = new Promise<number | null>(resolve =>
        host?.once('exit', code => {
          resolve(code);
        }),
      );
      host?.stdin?.end();
      return exited;
    }

    /** Makes the folder of the sockets and plants `names` in it: each a file, a link to a missing name or a pipe. */
    function planted(
      names: ReadonlyArray<[string, 'file' | 'dangling' | 'pipe']>,
    ) {
      mkdirSync(path.join(folder, 'x11'));
      for (const [name, kind] of names) {
        const entry = path.join(folder, 'x11', name);
        if (kind === 'file') {
          writeFileSync(entry, 'kept');
        } else if (kind === 'dangling') {
          symlinkSync(path.join(folder, 'missing'), entry);
        } else {
          spawnSync('mkfifo', [entry]);
        }
      }
    }

    it('F-1008 AC-1, AC-26: with no folder yet, the relay host makes it, sticky and open to every user, and binds X0 in it: a socket file, mode 0600, the user’s', async () => {
      const lines = await readyLines([`x11@${prefix()}`]);
      const socket = lstatSync(`${prefix()}0`);
      deepStrictEqual(
        [
          lines,
          (statSync(path.dirname(prefix())).mode & 0o7777).toString(8),
          socket.isSocket(),
          (socket.mode & 0o777).toString(8),
          socket.uid === process.getuid?.(),
        ],
        [[`x11=${prefix()}0`], '1777', true, '600', true],
      );
    });

    it('F-1008 AC-9, AC-26: the lowest number with any entry free is bound: a file, a link, a dangling link and a pipe are passed over and left as they were', async () => {
      planted([
        ['X0', 'file'],
        ['X1', 'dangling'],
        ['X3', 'pipe'],
      ]);
      symlinkSync(
        path.join(folder, 'x11', 'X0'),
        path.join(folder, 'x11', 'X4'),
      );
      const lines = await readyLines([`x11@${prefix()}`]);
      function numbered(number: number): string {
        return `${prefix()}${String(number)}`;
      }
      deepStrictEqual(
        [
          lines,
          lstatSync(numbered(2)).isSocket(),
          readFileSync(numbered(0), 'utf8'),
          readlinkSync(numbered(1)),
          lstatSync(numbered(3)).isFIFO(),
          readlinkSync(numbered(4)),
        ],
        [
          [`x11=${numbered(2)}`],
          true,
          'kept',
          path.join(folder, 'missing'),
          true,
          numbered(0),
        ],
      );
    });

    it('F-1008 AC-9: number 4095 is the last one tried: it is bound when it is the only one free, and with every number taken the kind is left out, ready still told', async () => {
      planted([]);
      for (let number = 0; number < 4095; number += 1) {
        symlinkSync(
          path.join(folder, 'missing'),
          `${prefix()}${String(number)}`,
        );
      }
      const last = await readyLines([`x11@${prefix()}`]);
      await ended();
      frames = [];
      rmSync(`${prefix()}4095`);
      symlinkSync(path.join(folder, 'missing'), `${prefix()}4095`);
      const none = await readyLines([`x11@${prefix()}`]);
      deepStrictEqual([last, none], [[`x11=${prefix()}4095`], []]);
    });

    it('F-1008 AC-21: a folder the user cannot write leaves the kind out, silently, and the other kinds are served', async function () {
      if (process.getuid?.() === 0) {
        this.skip();
      }
      planted([]);
      chmodSync(path.dirname(prefix()), 0o555);
      const lines = await readyLines([`x11@${prefix()}`, 'ssh-agent']);
      chmodSync(path.dirname(prefix()), 0o755);
      deepStrictEqual(
        [lines, existsSync(`${prefix()}0`), frames[0]?.type],
        [[], false, 'ready'],
      );
    });

    it('F-1008 AC-10: the end of its input leaves the socket it bound where it is, and the next relay host takes the next number', async () => {
      const first = await readyLines([`x11@${prefix()}`]);
      const status = await ended();
      const left = lstatSync(`${prefix()}0`).isSocket();
      frames = [];
      const second = await readyLines([`x11@${prefix()}`]);
      deepStrictEqual(
        [first, status, left, second],
        [[`x11=${prefix()}0`], 0, true, [`x11=${prefix()}1`]],
      );
    });

    it('a kind whose socket cannot be bound in the connection’s folder ends the relay host with status 1', async () => {
      host = spawn(process.execPath, [
        path.join(folder, 'relay-host.js'),
        'k'.repeat(200),
      ]);
      const exited = await new Promise<number | null>(resolve =>
        host?.once('exit', code => {
          resolve(code);
        }),
      );
      deepStrictEqual(exited, 1);
    });
  });
});
