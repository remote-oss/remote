import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, spawn} from 'node:child_process';
import {type AddressInfo, createServer, type Server} from 'node:net';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  RELAY_READY_MARKER,
  RELAY_TEXT,
  relayArguments,
} from '../../src/proxy/relay.ts';

/** What a relay child did: whether it wrote the marker, what came back on its standard output, its error output and its exit code. */
interface Outcome {
  marker: boolean;
  standardOutput: string;
  standardError: string;
  code: number | null;
}

describe('the relay of a WSL stream (card #5257)', () => {
  it('hands wsl.exe the distro, the server’s node, the fixed text and the port, each as one argument', () => {
    deepStrictEqual(
      relayArguments('Ubuntu', '/home/u/.vscode-server/bin/c1/node', 40123),
      [
        '-d',
        'Ubuntu',
        '--exec',
        '/home/u/.vscode-server/bin/c1/node',
        '-e',
        RELAY_TEXT,
        '40123',
      ],
    );
  });

  it('refuses a port that is not an integer from 1 to 65535', () => {
    deepStrictEqual(
      [0, 65536, 1.5, Number.NaN].map(port => {
        try {
          relayArguments('Ubuntu', '/node', port);
          return false;
        } catch (caught) {
          return caught instanceof RangeError;
        }
      }),
      [true, true, true, true],
    );
  });

  it('passes a distro name with spaces and a quote as one argument, unchanged', () => {
    deepStrictEqual(
      relayArguments("my distro's", '/node', 1)[1],
      "my distro's",
    );
  });

  it('is fixed text that survives any quoting layer: nothing interpolated, no file or process module, one line of single quotes with no backslash, under 2000 characters', () => {
    deepStrictEqual(
      {
        interpolated: RELAY_TEXT.includes('${'),
        childProcess: RELAY_TEXT.includes('child_process'),
        required: [...RELAY_TEXT.matchAll(/require\(["']([^"']+)["']\)/gu)].map(
          match => match[1],
        ),
        noDoubleQuote: !RELAY_TEXT.includes('"'),
        oneLine: !RELAY_TEXT.includes('\n'),
        noBackslash: !RELAY_TEXT.includes('\\'),
        shortEnough: RELAY_TEXT.length < 2000,
      },
      {
        interpolated: false,
        childProcess: false,
        required: ['net'],
        noDoubleQuote: true,
        oneLine: true,
        noBackslash: true,
        shortEnough: true,
      },
    );
  });
});

describeHostScriptRuns(
  'the relay of a WSL stream, run for real (card #5257)',
  function () {
    this.timeout(10_000);
    const children: ChildProcess[] = [];
    const servers: Server[] = [];

    afterEach(() => {
      for (const child of children.splice(0)) {
        child.kill('SIGKILL');
      }
      for (const server of servers.splice(0)) {
        server.close();
      }
    });

    /** An echo server on a free port of 127.0.0.1; it gives the port. */
    async function echoServer(): Promise<{server: Server; port: number}> {
      const server = createServer(connection => {
        connection.pipe(connection);
      });
      servers.push(server);
      await new Promise<void>(resolve => {
        server.listen(0, '127.0.0.1', resolve);
      });
      return {server, port: (server.address() as AddressInfo).port};
    }

    /** Runs the relay on `argument` as the server's node would, writes `input` once the marker shows, and gives the outcome. */
    function relayed(argument: string, input?: string): Promise<Outcome> {
      return new Promise(resolve => {
        const child = spawn(process.execPath, ['-e', RELAY_TEXT, argument]);
        children.push(child);
        let standardOutput = '';
        let standardError = '';
        child.stdout.on('data', (chunk: Buffer) => {
          standardOutput += chunk.toString();
          if (input !== undefined && standardOutput === input) {
            child.stdin.end();
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          standardError += chunk.toString();
          if (
            input !== undefined &&
            standardError.includes(RELAY_READY_MARKER)
          ) {
            child.stdin.write(input);
          }
        });
        child.on('close', code => {
          resolve({
            marker: standardError.includes(RELAY_READY_MARKER),
            standardOutput,
            standardError,
            code,
          });
        });
      });
    }

    it('it writes the marker once connected, gives back what an echo server answers and exits 0 when its input ends', async () => {
      const {port} = await echoServer();
      const outcome = await relayed(String(port), 'ping\n');
      deepStrictEqual(
        {
          marker: outcome.marker,
          echoed: outcome.standardOutput,
          code: outcome.code,
        },
        {marker: true, echoed: 'ping\n', code: 0},
      );
    });

    it('a port that is no number exits 2 and writes nothing', async () => {
      const outcome = await relayed('abc');
      deepStrictEqual(
        {
          standardOutput: outcome.standardOutput,
          standardError: outcome.standardError,
          code: outcome.code,
        },
        {standardOutput: '', standardError: '', code: 2},
      );
    });

    it('a server that is gone exits 1 without the marker, naming only the error’s code', async () => {
      const {server, port} = await echoServer();
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve();
        });
      });
      const outcome = await relayed(String(port));
      deepStrictEqual(
        {
          marker: outcome.marker,
          standardError: outcome.standardError,
          code: outcome.code,
        },
        {marker: false, standardError: 'ECONNREFUSED', code: 1},
      );
    });
  },
);
