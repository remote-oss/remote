/**
 * @fileoverview A stopped Podman machine on a macOS or Windows client (card #5640, F-0202 AC-72): with
 * `dev.containers.dockerPath` set to `podman`, Reopen in Container starts the default machine without a question, shows
 * Starting Docker with its Cancel while it comes up, and the window connects once Podman answers; Cancel on that
 * notification leaves the window local with no dialog.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  reopenInContainer,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerNotification,
  dialogOf,
  notificationButtons,
  notifications,
} from '../windows/renderer.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';

const run = promisify(execFile);

/** The notification of the start (STR:S332). */
const STARTING = 'Starting Docker (show log)';

/** How long the machine may take to start and the window to connect to its container. */
const CONNECT_MILLISECONDS = 600_000;

/** Runs `podman` with `parameters` and gives what it printed. */
async function podman(...parameters: string[]): Promise<string> {
  return (await run('podman', parameters)).stdout;
}

/** Whether the default machine, the entry that is `Default` or else the only one, is running. */
async function machineRuns(): Promise<boolean> {
  const machines = JSON.parse(
    await podman('machine', 'list', '--format', 'json'),
  ) as Array<{Default?: boolean; Running?: boolean}>;
  const machine = machines.find(each => each.Default === true) ?? machines[0];
  return machine?.Running === true;
}

/** Stops the machine and waits until it is stopped. */
async function machineStopped(): Promise<void> {
  await podman('machine', 'stop').catch(() => undefined);
  await waitFor(
    'the Podman machine to be stopped',
    async () => !(await machineRuns()),
    120_000,
  );
}

/** Removes the run's containers from Podman. */
async function containersRemoved(): Promise<void> {
  const containerIds = (
    await podman(
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    ).catch(() => '')
  )
    .split('\n')
    .filter(line => line !== '');
  if (containerIds.length > 0) {
    await podman('rm', '--force', ...containerIds);
  }
}

/** Waits until window `name` shows the notification `message`. */
async function toastShown(name: string, message: string): Promise<void> {
  await waitFor(
    `the toast ${message}`,
    async () =>
      (await notifications(name).catch(() => [] as string[])).includes(message),
    60_000,
  );
}

describe('A stopped Podman machine on a macOS or Windows client (card #5640)', function () {
  this.timeout(1_800_000);

  before(async () => {
    const archive = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'podman-image.tar',
    );
    await run('docker', [
      'save',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      '-o',
      archive,
    ]);
    await podman('machine', 'start');
    await podman('load', '-i', archive);
    await machineStopped();
  });

  afterEach(async () => {
    await containersRemoved().catch(() => undefined);
    await machineStopped().catch(() => undefined);
  });

  /** What the machine and its programs were at this moment, for the failure of a row to carry. */
  async function machineFacts(): Promise<string> {
    const listing = await podman('machine', 'list', '--format', 'json').catch(
      (caught: unknown) => `no listing: ${String(caught)}`,
    );
    const processes =
      process.platform === 'win32'
        ? await run('tasklist').then(
            done => done.stdout,
            () => 'no process list',
          )
        : await run('ps', ['-axo', 'pid,etime,command']).then(
            done =>
              done.stdout
                .split('\n')
                .filter(line => /podman|vfkit|gvproxy/u.test(line))
                .join('\n'),
            () => 'no process list',
          );
    return `machine list: ${listing}\nprocesses of Podman: ${processes}`;
  }

  /** The row, whichever platform it runs on: the machine is stopped, Reopen in Container starts it and the window connects. */
  async function startedWithoutAQuestion(label: string): Promise<void> {
    const folder = devContainerFolder(label, {name: 'C5640 Machine'});
    const stoppedBefore = !(await machineRuns());
    const factsBefore = await machineFacts();
    const name = await openFolderWindow(folder);
    try {
      const opening = reopenInContainer(name, CONNECT_MILLISECONDS);
      await toastShown(name, STARTING);
      const buttons = await notificationButtons(name, STARTING);
      await opening;
      await connectedToContainer(name, CONNECT_MILLISECONDS);
      deepStrictEqual(
        {
          stoppedBefore,
          buttons,
          remoteName: (await windowState(name)).remoteName,
          running: await machineRuns(),
          dialog: await dialogOf(name),
        },
        {
          stoppedBefore: true,
          buttons: ['Cancel'],
          remoteName: 'dev-container',
          running: true,
          dialog: undefined,
        },
      );
    } catch (caught) {
      throw new Error(
        `${caught instanceof Error ? caught.message : String(caught)}\nbefore the reopen: ${factsBefore}\nat the failure: ${await machineFacts()}\nthe last lines of the containers log: ${JSON.stringify(containersLog().slice(-40))}`,
        {cause: caught},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  }

  it('F-0202 AC-72 (c5640-podman-machine-mac): with Podman as the program and its machine stopped, Reopen in Container starts the machine with Starting Docker and its Cancel, and the window connects with no dialog', async function () {
    if (process.platform !== 'darwin') {
      this.skip();
    }
    await startedWithoutAQuestion('c5640-podman-machine-mac');
  });

  it('F-0202 AC-72 (c5640-podman-machine-win): with Podman as the program and its machine stopped, Reopen in Container starts the machine with Starting Docker and its Cancel, and the window connects with no dialog', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    await startedWithoutAQuestion('c5640-podman-machine-win');
  });

  it('F-0202 AC-72 (c5640-podman-machine-cancel): Cancel on Starting Docker while the machine starts leaves the window local, with no container, no notification and no dialog', async () => {
    const folder = devContainerFolder('c5640-podman-machine-cancel', {
      name: 'C5640 Cancel',
    });
    const name = await openFolderWindow(folder);
    try {
      // The notice that the folder holds a configuration is the editor's own and stays until it is dismissed.
      await new Promise(resolve => setTimeout(resolve, 3000));
      const opening = reopenInContainer(name, CONNECT_MILLISECONDS);
      opening.catch(() => undefined);
      await toastShown(name, STARTING);
      await answerNotification(name, STARTING, 'Cancel');
      await opening.catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 15_000));
      deepStrictEqual(
        {
          toasts: await notifications(name),
          dialog: await dialogOf(name),
          remoteName: (await windowState(name)).remoteName,
        },
        {toasts: [], dialog: undefined, remoteName: null},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
