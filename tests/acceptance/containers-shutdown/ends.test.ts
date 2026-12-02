import {deepStrictEqual} from 'node:assert';
import {execFile, spawn} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  reloadWindow,
  reopenInContainer,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {statusItem} from '../windows/renderer.ts';
import {
  closedAndWatched,
  connectedWindow,
  engineNow,
  removeContainersOf,
  stateOf,
  stayedRunning,
  stoppedWithin,
  timedEventsSince,
  watched,
} from './support.ts';
import {stoppedThenStartedOnce} from './stop-order.ts';

const execFileAsync = promisify(execFile);

/** A Dockerfile configuration of the run's image, with `lines` after its FROM. */
function dockerfileFolder(
  name: string,
  lines: string,
  configuration: Readonly<Record<string, unknown>> = {},
  base: string = variable('HARNESS_DEVCONTAINER_IMAGE'),
): string {
  const folder = devContainerFolder(name, {
    name: 'Shutdown',
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
    ...configuration,
  });
  writeFileSync(
    path.join(folder, '.devcontainer', 'Dockerfile'),
    `FROM ${base}\n${lines}`,
  );
  return folder;
}

/** The status Docker gives `containerId`, or `gone`. */
async function statusOf(containerId: string): Promise<string> {
  const state = await stateOf(containerId);
  return state === 'gone' ? state : state.status;
}

describe('what ends a window decides when its container stops (card containers-69)', function () {
  this.timeout(900_000);

  it('F-0417 AC-12 (e12): a command that exits 3 four seconds after the signal shows Exited (3) about 15 s after the close, and one that ignores it Exited (137) about 21 s after', async () => {
    const results = [];
    const outcomes: string[] = [];
    for (const [label, trap, exitCode, window] of [
      ['exits', "trap 'sleep 4; exit 3' TERM", 3, {from: 13, until: 18}],
      ['ignores', "trap '' TERM", 137, {from: 19, until: 24}],
    ] as const) {
      const folder = dockerfileFolder(
        `c69-e12-${label}`,
        `CMD ["sh", "-c", "${trap}; while :; do sleep 1; done"]\n`,
        {overrideCommand: false},
      );
      const window2 = await openFolderWindow(folder);
      await reopenInContainer(window2, 300_000);
      const [containerId = ''] = await devContainersOf(folder);
      try {
        const outcome = await closedAndWatched(
          {window: window2, folder, containerId},
          // The wait is long for the signal-ignoring command so that a stop that comes late shows when it came.
          label === 'exits' ? 22 : 40,
        );
        results.push([label, stoppedWithin(outcome, exitCode, window)]);
        outcomes.push(`${label}: ${JSON.stringify(outcome)}`);
      } finally {
        await removeContainersOf(folder);
      }
    }
    deepStrictEqual(
      results,
      [
        ['exits', true],
        ['ignores', true],
      ],
      outcomes.join('; '),
    );
  });

  it("card #2645 (c2645-reopen-during-stop): a folder reopened while the closed window's stop of a container that ignores the signal still runs waits for that stop, then starts the container and connects", async () => {
    const folder = dockerfileFolder(
      'c2645-reopen-stop',
      `CMD ["sh", "-c", "trap '' TERM; while :; do sleep 1; done"]\n`,
      {overrideCommand: false},
    );
    const window = await openFolderWindow(folder);
    await reopenInContainer(window, 300_000);
    const [containerId = ''] = await devContainersOf(folder);
    let again: string | undefined;
    try {
      const closedAt = await engineNow();
      await closeWindow(window);
      // The check runs 10 s after the close, and docker stop then waits its full 10 s for a command that ignores the signal.
      await new Promise(resolve => setTimeout(resolve, 12_000));
      const stoppingAtReopen = await statusOf(containerId);
      again = await openFolderWindow(folder);
      await reopenInContainer(again, 300_000);
      // The wait for the stop is the reopen's wherever it is spent, so the row reads the container's own order in the
      // engine's clock: the stop's die, then one start, and the window connected to that same running container.
      const timeline = await timedEventsSince(containerId, closedAt);
      deepStrictEqual(
        [
          stoppingAtReopen,
          stoppedThenStartedOnce(timeline, closedAt),
          await devContainersOf(folder),
          await statusOf(containerId),
        ],
        ['running', true, [containerId], 'running'],
        `the container's events since the close at ${String(closedAt)} of the engine's clock: ${JSON.stringify(timeline)}`,
      );
    } finally {
      if (again !== undefined) {
        await closeWindow(again).catch(() => undefined);
      }
      await removeContainersOf(folder);
    }
  });

  it('F-0417 AC-22 (e22): a process started in the container from the host with docker exec, detached or an interactive shell held open, does not keep it running', async () => {
    const connected = await connectedWindow('c69-e22');
    // The shell is held open by its standard input: it ends only when the container does.
    const shell = spawn('docker', ['exec', '-i', connected.containerId, 'sh'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const shellEnded = new Promise<number | null>(resolve => {
      shell.once('exit', code => {
        resolve(code);
      });
    });
    try {
      await execFileAsync('docker', [
        'exec',
        '-d',
        connected.containerId,
        'sleep',
        '600',
      ]);
      await waitFor(
        'the interactive shell to run in the container',
        async () =>
          await execFileAsync('docker', [
            'exec',
            connected.containerId,
            'sh',
            '-c',
            'ps -eo args | grep -c "^sh$"',
          ]).then(
            ({stdout}) => Number(stdout.trim()) > 0,
            () => false,
          ),
        30_000,
      );
      const outcome = await closedAndWatched(connected, 20);
      const shellEnds = await Promise.race([
        shellEnded.then(() => true),
        new Promise<boolean>(resolve => {
          setTimeout(() => {
            resolve(false);
          }, 10_000);
        }),
      ]);
      deepStrictEqual(
        [stoppedWithin(outcome, 0), shellEnds],
        [true, true],
        JSON.stringify(outcome),
      );
    } finally {
      shell.kill();
      await removeContainersOf(connected.folder);
    }
  });

  it('F-0417 AC-62 (e62): a postCreateCommand that is still running at the close does not keep the container running', async () => {
    const connected = await connectedWindow('c69-e62', {
      postCreateCommand: 'sleep 60',
    });
    try {
      const outcome = await closedAndWatched(connected, 20);
      deepStrictEqual(stoppedWithin(outcome, 0), true, JSON.stringify(outcome));
    } finally {
      await removeContainersOf(connected.folder);
    }
  });

  it('F-0417 AC-66, AC-68 (e66): a foreground postStartCommand of ten minutes and a detached one do not keep the container running', async () => {
    const results = [];
    for (const [label, command] of [
      ['foreground', 'sleep 600'],
      ['detached', 'nohup sleep 600 >/dev/null 2>&1 &'],
    ] as const) {
      const connected = await connectedWindow(`c69-e66-${label}`, {
        postStartCommand: command,
        waitFor: 'postCreateCommand',
      });
      try {
        results.push([
          label,
          stoppedWithin(await closedAndWatched(connected, 20), 0),
        ]);
      } finally {
        await removeContainersOf(connected.folder);
      }
    }
    deepStrictEqual(results, [
      ['foreground', true],
      ['detached', true],
    ]);
  });

  it('F-0417 AC-57 (e57): a window closed after its container started but while it still says Opening Remote... has the container stopped about 11 s later', async () => {
    const folder = devContainerFolder('c69-e57', {
      name: 'Shutdown',
      postCreateCommand: 'sleep 90',
      waitFor: 'postCreateCommand',
    });
    const window = await openFolderWindow(folder);
    void startInWindow(window, 'remote-containers.reopenInContainer');
    let containerId = '';
    await waitFor(
      'the container to run while the window is still connecting',
      async () => {
        [containerId = ''] = await devContainersOf(folder);
        return containerId !== '' && (await stateOf(containerId)) !== 'gone';
      },
      180_000,
    );
    try {
      // The precondition of the criterion: the window still says Opening Remote... when it is closed.
      const indicator = (await statusItem(window, 'status.host')).text;
      const outcome = await closedAndWatched({window, folder, containerId}, 22);
      deepStrictEqual(
        [indicator, stoppedWithin(outcome, 0, {from: 9, until: 17})],
        ['Opening Remote...', true],
        JSON.stringify(outcome),
      );
    } finally {
      await removeContainersOf(folder);
    }
  });

  it('F-0417 AC-67 (e67): a Dockerfile’s LABEL devcontainer.metadata with none, on a base image that has its own metadata label, is not on the container’s label as a shutdownAction, and the container is stopped', async () => {
    const baseFolder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c69-e67-base',
    );
    mkdirSync(baseFolder, {recursive: true});
    writeFileSync(
      path.join(baseFolder, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"remoteUser":"root"}]'\n`,
    );
    const base =
      `c69-labelled-base-${variable('HARNESS_RUN_ID')}`.toLowerCase();
    await execFileAsync('docker', ['build', '-t', base, baseFolder]);
    const folder = dockerfileFolder(
      'c69-e67',
      `LABEL devcontainer.metadata='[{"shutdownAction":"none"}]'\n`,
      {},
      base,
    );
    try {
      const window = await openFolderWindow(folder);
      await reopenInContainer(window, 300_000);
      const [containerId = ''] = await devContainersOf(folder);
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '--format',
        '{{index .Config.Labels "devcontainer.metadata"}}',
        containerId,
      ]);
      const outcome = await closedAndWatched({window, folder, containerId}, 20);
      deepStrictEqual(
        [stdout.includes('shutdownAction'), stoppedWithin(outcome, 0)],
        [false, true],
        `${stdout} ${JSON.stringify(outcome)}`,
      );
    } finally {
      await removeContainersOf(folder);
      await execFileAsync('docker', ['image', 'rm', '--force', base]);
    }
  });

  it('F-0417 AC-69 (e69): a container made with only the folder’s two labels stays running after its window is closed when the file says none, and is stopped when the file does not: its stop begins about 11 s after the close, and a `sleep` that ignores the signal is killed 10 s later', async () => {
    const results: Array<[boolean, boolean]> = [];
    for (const [label, configuration] of [
      ['c69-e69', {shutdownAction: 'none'}],
      ['c69-e69-default', {}],
    ] as const) {
      const folder = devContainerFolder(label, {
        name: 'Shutdown',
        ...configuration,
      });
      const configFile = path.join(
        folder,
        '.devcontainer',
        'devcontainer.json',
      );
      const {stdout} = await execFileAsync('docker', [
        'run',
        '-d',
        ...runLabelArguments(),
        '--label',
        `devcontainer.local_folder=${folder}`,
        '--label',
        `devcontainer.config_file=${configFile}`,
        '--mount',
        `type=bind,source=${folder},target=/workspaces/${path.basename(folder)}`,
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        'sleep',
        '3600',
      ]);
      const containerId = stdout.trim();
      const window = await openFolderWindow(folder);
      await reopenInContainer(window);
      try {
        const reused = (await devContainersOf(folder)).length === 1;
        const outcome = await closedAndWatched(
          {window, folder, containerId},
          label === 'c69-e69' ? 40 : 30,
        );
        results.push([
          reused,
          label === 'c69-e69'
            ? stayedRunning(outcome)
            : // The stop begins about 11 s after the close; the container's `sleep` is its first process and ignores the signal.
              stoppedWithin(outcome, 137, {from: 19, until: 24}),
        ]);
      } finally {
        await removeContainersOf(folder, [containerId]);
      }
    }
    deepStrictEqual(results, [
      [true, true],
      [true, true],
    ]);
  });

  it('F-0417 AC-24 (e24): a reload keeps the container running for 40 s with no kill, stop or die, and the close after it stops it', async () => {
    const connected = await connectedWindow('c69-e24');
    try {
      // The container is watched from the reload's start: a stop and a start during the reload show.
      const began = Date.now();
      const watching = watched(connected.containerId, 40, began);
      await reloadWindow(connected.window);
      await connectedToContainer(connected.window, 300_000);
      const during = await watching;
      const outcome = await closedAndWatched(connected, 20);
      deepStrictEqual(
        [stayedRunning(during), stoppedWithin(outcome, 0)],
        [true, true],
        JSON.stringify([during, outcome]),
      );
    } finally {
      await removeContainersOf(connected.folder);
    }
  });
});
