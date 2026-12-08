import {deepStrictEqual, strictEqual, rejects} from 'node:assert';
import {spawn, type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

/** The part of the windows harness these rows call, from its bundle (the tools' project can't import its sources). */
interface Harness {
  closeWindow(name: string, milliseconds?: number): Promise<void>;
  closeContained(
    name: string,
    dismiss: (window: string) => Promise<void>,
    milliseconds?: number,
  ): Promise<'closed' | 'dismissed' | 'killed'>;
  isOpen(name: string): boolean;
  recordedProcessState(name: string): 'none' | 'live' | 'ended';
  connectionLog(options?: {withTimes?: boolean}): string[];
}

const NAME = 'w1';

/** The lines of window `name`'s commands file in `folder`, as the test wrote them. */
function commandLines(folder: string): Array<Record<string, unknown>> {
  return readFileSync(path.join(folder, `${NAME}.commands.jsonl`), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

describe('closeWindow (card tooling-84, #1505)', () => {
  let bundleFolder = '';
  let harness: Harness;
  let folder = '';
  let previous: string | undefined;
  let extensionHost: ChildProcess;

  before(async () => {
    const {build} = await import('esbuild');
    bundleFolder = mkdtempSync(path.join(tmpdir(), 'window-close-bundle-'));
    const bundle = path.join(bundleFolder, 'harness.cjs');
    await build({
      entryPoints: [
        path.join(
          import.meta.dirname,
          '..',
          'tests',
          'acceptance',
          'windows',
          'harness.ts',
        ),
      ],
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['vscode'],
      logLevel: 'silent',
    });
    harness = createRequire(import.meta.url)(bundle) as Harness;
  });

  after(() => {
    rmSync(bundleFolder, {recursive: true, force: true});
  });

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'window-close-'));
    mkdirSync(path.join(folder, 'pids'));
    previous = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
    process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = path.join(folder, 'pids');
    // A process that stands for the window's extension host, recorded as the agent records its own.
    extensionHost = spawn('sleep', ['30'], {stdio: 'ignore'});
    writeFileSync(path.join(folder, 'pids', String(extensionHost.pid)), NAME);
  });

  afterEach(() => {
    extensionHost.kill('SIGKILL');
    if (previous === undefined) {
      delete process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
    } else {
      process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = previous;
    }
    rmSync(folder, {recursive: true, force: true});
  });

  it('tooling-84: a window whose agent reports deactivated is closed, its extension host still running', async () => {
    setTimeout(() => {
      appendFileSync(
        path.join(folder, `${NAME}.events.jsonl`),
        `${JSON.stringify({event: 'deactivated'})}\n`,
      );
    }, 300);
    await harness.closeWindow(NAME, 5_000);
    strictEqual(extensionHost.exitCode, null);
  });

  it('tooling-84: a window whose extension host exits without the event is closed', async () => {
    setTimeout(() => {
      extensionHost.kill('SIGKILL');
    }, 300);
    await harness.closeWindow(NAME, 5_000);
  });

  it('tooling-84, #2482: a window that neither deactivates nor exits fails after the wait, naming its extension host and what its agent shows', async () => {
    await rejects(harness.closeWindow(NAME, 1_000), {
      message: new RegExp(
        `^timed out waiting for window ${NAME} to deactivate: its extension host ${String(extensionHost.pid)} is still running; the close was not accepted by the window's agent; running commands: \\[\\]; its last events: \\[\\]; its recorded processes: \\["${String(extensionHost.pid)} [A-Z] \\([a-z ]+\\) parent \\d+"\\]$`,
        'u',
      ),
    });
  });

  it('#2482: the failure names a command the agent accepted that has not ended, and the last events with their ages', async () => {
    writeFileSync(
      path.join(folder, `${NAME}.commands.jsonl`),
      `${JSON.stringify({id: 'earlier', command: 'workbench.action.terminal.new'})}\n`,
    );
    writeFileSync(
      path.join(folder, `${NAME}.events.jsonl`),
      `${JSON.stringify({event: 'accepted', id: 'earlier', time: Date.now()})}\n`,
    );
    await rejects(harness.closeWindow(NAME, 1_000), {
      message:
        /the close was not accepted by the window's agent; running commands: \["workbench\.action\.terminal\.new accepted \d+ s ago"\]; its last events: \["accepted workbench\.action\.terminal\.new \d+ s ago"\]; /u,
    });
  });

  it('#2490: the connection log read for a failure keeps the time of each line, and the one read for a row does not', () => {
    const logFile = path.join(folder, 'connection.log');
    writeFileSync(
      logFile,
      '[10:00:01.250] Resolving ssh-remote+harness, attempt 1\n\n[10:00:01.900] the connection helper exits with 0\n',
    );
    const previousLog = process.env.REMOTE_OSS_ACCEPTANCE_LOG;
    process.env.REMOTE_OSS_ACCEPTANCE_LOG = logFile;
    try {
      deepStrictEqual(
        [harness.connectionLog(), harness.connectionLog({withTimes: true})],
        [
          [
            'Resolving ssh-remote+harness, attempt 1',
            'the connection helper exits with 0',
          ],
          [
            '[10:00:01.250] Resolving ssh-remote+harness, attempt 1',
            '[10:00:01.900] the connection helper exits with 0',
          ],
        ],
      );
    } finally {
      if (previousLog === undefined) {
        delete process.env.REMOTE_OSS_ACCEPTANCE_LOG;
      } else {
        process.env.REMOTE_OSS_ACCEPTANCE_LOG = previousLog;
      }
    }
  });

  it('a close the window accepted stays as it is', async () => {
    setTimeout(() => {
      const [close] = commandLines(folder);
      appendFileSync(
        path.join(folder, `${NAME}.events.jsonl`),
        `${JSON.stringify({event: 'accepted', id: close?.id})}\n${JSON.stringify({event: 'deactivated'})}\n`,
      );
    }, 300);
    await harness.closeWindow(NAME, 5_000);
    strictEqual(commandLines(folder).length, 1);
  });

  it('a close no start of the window accepted is taken back, so a later window of the name never runs it', async () => {
    setTimeout(() => {
      extensionHost.kill('SIGKILL');
    }, 300);
    await harness.closeWindow(NAME, 5_000);
    const [close, withdrawal] = commandLines(folder);
    deepStrictEqual(
      [close?.command, withdrawal],
      ['workbench.action.closeWindow', {id: close?.id, withdrawn: true}],
    );
  });

  it('a close that timed out is taken back too', async () => {
    const outcome = await harness.closeWindow(NAME, 500).then(
      () => 'closed',
      () => 'timed out',
    );
    deepStrictEqual(
      [outcome, commandLines(folder).at(-1)?.withdrawn],
      ['timed out', true],
    );
  });

  it('a close that works is the first outcome and dismisses nothing', async () => {
    let dismissed = 0;
    setTimeout(() => {
      appendFileSync(
        path.join(folder, `${NAME}.events.jsonl`),
        `${JSON.stringify({event: 'deactivated'})}\n`,
      );
    }, 300);
    const outcome = await harness.closeContained(
      NAME,
      () => {
        dismissed += 1;
        return Promise.resolve();
      },
      3_000,
    );
    deepStrictEqual([outcome, dismissed], ['closed', 0]);
  });

  it('a window that closes once its dialog is dismissed is closed by the second close', async () => {
    const outcome = await harness.closeContained(
      NAME,
      async () => {
        const ended = once(extensionHost, 'exit');
        extensionHost.kill('SIGKILL');
        await ended;
      },
      1_000,
    );
    strictEqual(outcome, 'dismissed');
  });

  it('the recorded processes of a window are none when it recorded no pid file, live while one runs, and ended once every one has', async () => {
    const none = harness.recordedProcessState('other-window');
    const live = harness.recordedProcessState(NAME);
    const ended = once(extensionHost, 'exit');
    extensionHost.kill('SIGKILL');
    await ended;
    deepStrictEqual(
      [none, live, harness.recordedProcessState(NAME)],
      ['none', 'live', 'ended'],
    );
  });

  it('a window that closes neither way has its extension host ended and is recorded as deactivated', async () => {
    appendFileSync(
      path.join(folder, `${NAME}.events.jsonl`),
      `${JSON.stringify({event: 'activated'})}\n`,
    );
    const outcome = await harness.closeContained(
      NAME,
      () => Promise.resolve(),
      500,
    );
    const events = readFileSync(
      path.join(folder, `${NAME}.events.jsonl`),
      'utf8',
    )
      .split('\n')
      .filter(line => line !== '')
      .map(line => (JSON.parse(line) as {event: string}).event);
    deepStrictEqual(
      [outcome, events.at(-1), harness.isOpen(NAME)],
      ['killed', 'deactivated', false],
    );
  });
});
