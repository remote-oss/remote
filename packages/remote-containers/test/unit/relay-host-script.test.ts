import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, spawn} from 'node:child_process';
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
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
