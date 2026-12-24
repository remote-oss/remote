import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  installRelayIpcScript,
  RELAY_IPC_SCRIPT,
  relayIpcScriptPath,
} from '../../src/relays/relay-ipc-script.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

/** What the client printed and its exit status. */
interface Run {
  stdout: string;
  stderr: string;
  status: number | null;
}

describe('the relay’s client in the container (card containers-181)', function () {
  this.timeout(20_000);
  describeHostScriptRuns('run as the container runs it', () => {
    let folder = '';
    let server: Server | undefined;
    const requests: string[] = [];

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'relay-ipc-'));
      writeFileSync(path.join(folder, 'relay-ipc.js'), RELAY_IPC_SCRIPT);
      requests.length = 0;
    });

    afterEach(() => {
      server?.close();
      server = undefined;
      rmSync(folder, {recursive: true, force: true});
    });

    /** Listens on a socket in the folder and answers each request line with `reply`. */
    async function listening(reply: string): Promise<string> {
      const socketPath = path.join(folder, 'ipc.sock');
      server = createServer(socket => {
        let received = '';
        socket.on('data', chunk => {
          received += chunk.toString();
          if (received.includes('\n')) {
            requests.push(received.trim());
            socket.end(reply);
          }
        });
      });
      await new Promise<void>(resolve => {
        server?.listen(socketPath, resolve);
      });
      return socketPath;
    }

    /** Runs the client with `argv` and `input` on its standard input, and `variable` as the relay's variable. */
    function client(
      argv: readonly string[],
      input: string,
      variable: string | undefined,
    ): Promise<Run> {
      return new Promise(resolve => {
        const environment: Record<string, string> = {};
        for (const [name, value] of Object.entries(process.env)) {
          if (value !== undefined && name !== 'REMOTE_CONTAINERS_IPC') {
            environment[name] = value;
          }
        }
        if (variable !== undefined) {
          environment.REMOTE_CONTAINERS_IPC = variable;
        }
        const child = spawn(
          process.execPath,
          [path.join(folder, 'relay-ipc.js'), ...argv],
          {env: environment},
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on('close', status => {
          resolve({stdout, stderr, status});
        });
        child.stdin.end(input);
      });
    }

    it('F-1002 AC-22 (c181-client-part): get, store and erase send fill, approve and reject with Git’s text, and print the host’s answer on their own streams', async () => {
      const socketPath = await listening(
        `${JSON.stringify({stdout: 'username=u\npassword=p\n', stderr: 'from the host\n'})}\n`,
      );
      const runs = [];
      for (const operation of ['get', 'store', 'erase']) {
        runs.push(
          await client(['git-credential', operation], 'host=h\n', socketPath),
        );
      }
      deepStrictEqual(
        [requests.map((line): unknown => JSON.parse(line)), runs[0]],
        [
          [
            {tool: 'git-credential', operation: 'fill', input: 'host=h\n'},
            {tool: 'git-credential', operation: 'approve', input: 'host=h\n'},
            {tool: 'git-credential', operation: 'reject', input: 'host=h\n'},
          ],
          {
            stdout: 'username=u\npassword=p\n',
            stderr: 'from the host\n',
            status: 0,
          },
        ],
      );
    });

    it('F-1002 BR-11 (c181-client-part): without the variable, with an empty one or one that names no listening socket, there is no output and no error', async () => {
      deepStrictEqual(
        [
          await client(['git-credential', 'get'], 'host=h\n', undefined),
          await client(['git-credential', 'get'], 'host=h\n', ''),
          await client(
            ['git-credential', 'get'],
            'host=h\n',
            path.join(folder, 'nobody.sock'),
          ),
        ],
        [0, 1, 2].map(() => ({stdout: '', stderr: '', status: 0})),
      );
    });

    it('F-1002 BR-11 (c181-client-part): an operation Git does not ask for, or a client called otherwise, sends nothing', async () => {
      const socketPath = await listening('{"stdout":"x","stderr":""}\n');
      const runs = [
        await client(['git-credential', 'list'], '', socketPath),
        await client(['other', 'get'], '', socketPath),
        await client([], '', socketPath),
        await client(['constructor', 'get'], '', socketPath),
        await client(['git-credential', 'constructor'], '', socketPath),
      ];
      deepStrictEqual(
        [requests, runs],
        [[], [0, 1, 2, 3, 4].map(() => ({stdout: '', stderr: '', status: 0}))],
      );
    });

    it('F-1005 AC-15 (the Docker client): get, store, erase and list send the Docker subcommand and the standard input, and print the host’s answer and exit with its status', async () => {
      const socketPath = await listening(
        `${JSON.stringify({stdout: 'credentials not found in native keychain', stderr: 'note', status: 1})}\n`,
      );
      const runs = [];
      for (const operation of ['get', 'store', 'erase', 'list']) {
        runs.push(
          await client(
            ['docker-credential', operation],
            'r.example',
            socketPath,
          ),
        );
      }
      deepStrictEqual(
        [requests.map((line): unknown => JSON.parse(line)), runs[0]],
        [
          ['get', 'store', 'erase', 'list'].map(operation => ({
            tool: 'docker-credential',
            operation,
            input: 'r.example',
          })),
          {
            stdout: 'credentials not found in native keychain',
            stderr: 'note',
            status: 1,
          },
        ],
      );
    });

    it('F-1005 AC-15 (the Docker client): an answer that holds a status of 0 ends with 0, and one that holds none or a status that is no integer ends with 255', async () => {
      const results = [];
      for (const reply of [
        '{"stdout":"{}","stderr":"","status":0}\n',
        '{"stdout":"x","stderr":""}\n',
        '{"stdout":"x","stderr":"","status":"1"}\n',
      ]) {
        const socketPath = await listening(reply);
        results.push(
          (await client(['docker-credential', 'get'], 'r', socketPath)).status,
        );
        server?.close();
        rmSync(socketPath, {force: true});
      }
      deepStrictEqual(results, [0, 255, 255]);
    });

    it('F-1005 AC-15 and AC-44 (the Docker client): without the variable, with an empty one or one that names no listening socket, there is no output and the status is 255', async () => {
      deepStrictEqual(
        [
          await client(['docker-credential', 'get'], 'r', undefined),
          await client(['docker-credential', 'get'], 'r', ''),
          await client(
            ['docker-credential', 'get'],
            'r',
            path.join(folder, 'nobody.sock'),
          ),
        ],
        [0, 1, 2].map(() => ({stdout: '', stderr: '', status: 255})),
      );
    });

    it('F-1005 AC-44 (c5952-other-sent): a subcommand the protocol does not have, none at all, or a name that only the Object prototype has, sends the operation other and never the subcommand, and ends with the status of the answer', async () => {
      const socketPath = await listening(
        '{"stdout":"","stderr":"no","status":1}\n',
      );
      const runs = [];
      for (const argv of [
        ['docker-credential', 'version'],
        ['docker-credential', 'frobnicate'],
        ['docker-credential', 'fill'],
        ['docker-credential', 'constructor'],
        ['docker-credential'],
      ]) {
        runs.push(await client(argv, 'in', socketPath));
      }
      deepStrictEqual(
        [requests, runs],
        [
          [1, 2, 3, 4, 5].map(
            () =>
              '{"tool":"docker-credential","operation":"other","input":"in"}',
          ),
          [1, 2, 3, 4, 5].map(() => ({stdout: '', stderr: 'no', status: 1})),
        ],
      );
    });

    it('F-1005 AC-44 (c5952-other-no-variable): version, an unknown subcommand and none, with no variable, an empty one or one that names no listening socket, send nothing and print nothing and end with 255', async () => {
      await listening('{"stdout":"x","stderr":"","status":0}\n');
      const runs = [];
      for (const variable of [
        undefined,
        '',
        path.join(folder, 'nobody.sock'),
      ]) {
        for (const argv of [
          ['docker-credential', 'version'],
          ['docker-credential', 'frobnicate'],
          ['docker-credential'],
        ]) {
          runs.push(await client(argv, '', variable));
        }
      }
      deepStrictEqual(
        [requests, runs],
        [[], runs.map(() => ({stdout: '', stderr: '', status: 255}))],
      );
    });

    it('F-1005 AC-44 (the Docker client): an answer that is not a JSON line prints nothing and ends with 255', async () => {
      const socketPath = await listening('garbage\n');
      deepStrictEqual(
        await client(['docker-credential', 'get'], 'r', socketPath),
        {stdout: '', stderr: '', status: 255},
      );
    });

    it('F-1002 7.E4 (c181-client-part): an answer that is not a JSON line prints nothing and still ends cleanly', async () => {
      const socketPath = await listening('garbage\n');
      deepStrictEqual(
        await client(['git-credential', 'get'], 'host=h\n', socketPath),
        {stdout: '', stderr: '', status: 0},
      );
    });
  });

  it('the client goes in the data folder under a name that follows its text, mode 0644, given as the script’s input', async () => {
    const channel = endingChannel({kind: 'exit', status: 0});
    const installed = await installRelayIpcScript(
      channel,
      '/home/dev/.server',
      new AbortController().signal,
    );
    const request = channel.calls.flatMap(call =>
      call.operation === 'runScript' ? [call.request] : [],
    )[0];
    deepStrictEqual(
      [
        installed,
        request?.input,
        request?.script.includes('chmod 0644'),
        relayIpcScriptPath('/home/dev/.server').startsWith(
          '/home/dev/.server/relay-ipc-',
        ),
      ],
      [
        {kind: 'written', path: relayIpcScriptPath('/home/dev/.server')},
        {kind: 'text', text: RELAY_IPC_SCRIPT},
        true,
        true,
      ],
    );
  });
});
