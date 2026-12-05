import {deepStrictEqual, rejects} from 'node:assert';
import {mock} from 'node:test';
import {testConnectionOf} from '../../src/diagnostics/test-connection.ts';
import {scriptedHost, type ShellScript} from './test-connection.fixture.ts';

/** A clock that moves 7 ms each time it is read. */
function steppingClock(): () => number {
  let time = 0;
  return () => {
    time += 7;
    return time;
  };
}

/** The command over a container shell and a host shell scripted as given; the log it wrote and each shell's spawns. */
function commandOver(
  container: ShellScript,
  host: ShellScript,
  options: {user?: string; held?: boolean} = {},
): {
  execute: () => Promise<void>;
  lines: string[];
  containerSpawns: string[][];
  hostSpawns: string[][];
  releaseContainer: () => void;
} {
  const inContainer = scriptedHost(container);
  const onHost = scriptedHost(host);
  const lines: string[] = [];
  const execute = testConnectionOf({
    held: () =>
      options.held === false
        ? undefined
        : {
            containerId: 'abc123',
            engine: inContainer.host,
            shell: onHost.host,
            remoteUser: options.user ?? 'vscode',
          },
    info: line => {
      lines.push(line);
    },
    now: steppingClock(),
  });
  return {
    execute,
    lines,
    containerSpawns: inContainer.spawned,
    hostSpawns: onHost.spawned,
    releaseContainer: () => {
      inContainer.release();
    },
  };
}

/** A log line with its durations hidden: they vary with the clock, and a summary line is the same whatever they are. */
function withoutMilliseconds(line: string): string {
  return line.replace(/\d+ ms/gu, '# ms');
}

/** The nested trace of one probe and its summary line, with durations hidden. */
function oneTrip(number: number, target: 'container' | 'host'): string[] {
  return [
    'Start: Run in container: echo ok; echo',
    'ok',
    '',
    'Stop (# ms): Run in container: echo ok; echo',
    `Roundtrip ${String(number)} to ${target} took # ms`,
  ];
}

/** The line that closes the container's shell: its place in the log is not fixed (BR-3). */
const CONTAINER_CLOSE = 'Stop (# ms): Run in container: sh';

describe('Test Connection (F-1202)', () => {
  it('F-1202 BR-3, BR-9: three round trips through the container, then three through the host, each logged with its summary line, and both shells opened and closed', async () => {
    const {execute, lines} = commandOver({kind: 'answers'}, {kind: 'answers'});
    await execute();
    const shown = lines.map(withoutMilliseconds);
    deepStrictEqual(
      [
        shown.filter(line => line !== CONTAINER_CLOSE),
        shown.filter(line => line === CONTAINER_CLOSE).length,
      ],
      [
        [
          'Start: Run in container: sh',
          ...[1, 2, 3].flatMap(number => oneTrip(number, 'container')),
          'Start: Run: sh',
          ...[1, 2, 3].flatMap(number => oneTrip(number, 'host')),
          'Stop (# ms): Run: sh',
        ],
        1,
      ],
    );
  });

  it('F-1202 BR-7, AC-16: the container shell is started as the window’s resolved user, and the host shell with no docker arguments', async () => {
    const root = commandOver(
      {kind: 'answers'},
      {kind: 'answers'},
      {user: 'root'},
    );
    const vscode = commandOver({kind: 'answers'}, {kind: 'answers'});
    await Promise.all([root.execute(), vscode.execute()]);
    deepStrictEqual(
      [root.containerSpawns, vscode.containerSpawns, vscode.hostSpawns],
      [
        [['exec', '-i', '--user', 'root', 'abc123', 'sh']],
        [['exec', '-i', '--user', 'vscode', 'abc123', 'sh']],
        [[]],
      ],
    );
  });

  it('F-1202 BR-1, 7.E2: with no connection the log says Not connected. and nothing is started', async () => {
    const {execute, lines, containerSpawns, hostSpawns} = commandOver(
      {kind: 'answers'},
      {kind: 'answers'},
      {held: false},
    );
    await execute();
    deepStrictEqual(
      [lines, containerSpawns, hostSpawns],
      [['Not connected.'], [], []],
    );
  });

  it('F-1202 BR-5, AC-7, AC-18: a container that cannot take an exec fails the command with the editor’s shell-server text and Docker’s own, leaves only the start line in the log and never starts the host shell', async () => {
    const paused =
      'Error response from daemon: Container abc123 is paused, unpause the container before exec';
    const {execute, lines, hostSpawns} = commandOver(
      {kind: 'ends', status: 1, stderr: `${paused}\n`},
      {kind: 'answers'},
    );
    const failure = await execute().then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );
    deepStrictEqual(
      [failure, lines.map(withoutMilliseconds), hostSpawns],
      [
        `Shell server terminated (code: 1, signal: null) ${paused}`,
        [
          'Start: Run in container: sh',
          'Start: Run in container: echo ok; echo',
          'Stop (# ms): Run in container: sh',
        ],
        [],
      ],
    );
  });

  it('F-1202 BR-5, AC-17, BR-8: a host that cannot start a shell fails the command after the container’s measurements, which stay in the log', async () => {
    const {execute, lines} = commandOver(
      {kind: 'answers'},
      {kind: 'refused', detail: 'spawn sh ENOENT'},
    );
    const failure = await execute().then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );
    deepStrictEqual(
      [
        failure,
        lines
          .map(withoutMilliseconds)
          .filter(line => line.startsWith('Roundtrip')),
      ],
      [
        'Shell server failed: Error: spawn sh ENOENT',
        [1, 2, 3].map(
          number => `Roundtrip ${String(number)} to container took # ms`,
        ),
      ],
    );
  });

  it('F-1202 BR-6: a round trip that is held back for an hour of the clock is still waited for, with no bound of the command’s own, and completes when the reply comes', async () => {
    mock.timers.enable({apis: ['setTimeout']});
    try {
      const {execute, lines, releaseContainer} = commandOver(
        {kind: 'held'},
        {kind: 'answers'},
      );
      let outcome = 'waiting';
      const running = execute().then(
        () => {
          outcome = 'done';
        },
        (caught: unknown) => {
          outcome = caught instanceof Error ? caught.message : 'failed';
        },
      );
      await new Promise(resolve => setImmediate(resolve));
      mock.timers.tick(60 * 60 * 1000);
      await new Promise(resolve => setImmediate(resolve));
      const duringHold = outcome;
      while (outcome === 'waiting') {
        releaseContainer();
        await new Promise(resolve => setImmediate(resolve));
      }
      await running;
      deepStrictEqual(
        [
          duringHold,
          outcome,
          lines.filter(line => line.startsWith('Roundtrip')).length,
        ],
        ['waiting', 'done', 6],
      );
    } finally {
      mock.timers.reset();
    }
  });

  it('F-1202 BR-2, AC-19: a second run while the first waits starts its own shells at once, and both complete', async () => {
    const {execute, lines} = commandOver({kind: 'answers'}, {kind: 'answers'});
    await Promise.all([execute(), execute()]);
    deepStrictEqual(
      lines.filter(line => line.startsWith('Roundtrip')).length,
      12,
    );
  });

  it('F-1202 BR-5: a shell that ends by a signal is reported with a null code', async () => {
    const {execute} = commandOver(
      {kind: 'ends', status: undefined, stderr: ''},
      {kind: 'answers'},
    );
    await rejects(
      execute,
      new Error('Shell server terminated (code: null, signal: null)'),
    );
  });
});
