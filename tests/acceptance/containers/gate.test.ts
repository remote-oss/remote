import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  commandsOf,
  devContainerFolder,
  devContainersOf,
  dockerVolumes,
  extensionPresent,
  inWindow,
  readUserSettings,
  reopenInContainer,
  reopenStarted,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerNotification,
  dialogOf,
  notificationButtons,
  notificationCentre,
  notifications,
  statusItem,
  waitForDialog,
  waitForDialogReading,
  waitForQuickPick,
  welcomeText,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {recoveryDialog, type DialogReading} from '../windows/dialog-reading.ts';
import {
  containerLabel,
  coreButtons,
  engineSuffix,
  recordedFolderOf,
  skipUntilEngineFakes,
} from '../windows/platform-forms.ts';
import {VIEW} from '../windows/dev-containers-view.ts';
import {
  folderProgram,
  NOT_RECORDED,
  RECORDS_CALLS,
  recordedCalls,
} from '../windows/folder-wrapper.ts';
import {dockerExeStandIn} from '../windows/docker-exe-stand-in.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** A program for `dev.containers.dockerPath` that answers late, and what a row does to start the delay. */
interface SlowDocker {
  program: string;
  /** Starts the delay once the engine checks have gone through, as the script does by passing them on at once. */
  slowOnceChecked(): Promise<void>;
  remove(): void;
}

/**
 * A docker that passes the version queries of the engine checks on at once and every other call on after `seconds`.
 * On Linux and macOS it is a shell script; on Windows, which starts no script without a shell, the docker.exe stand-in
 * of the run, which delays every call, so the delay is steered on only when the checks' last query, the plain
 * `version`, has come.
 */
function slowDocker(name: string, seconds: number): SlowDocker {
  const location = path.join(variable('HARNESS_RUN_FOLDER'), name);
  if (process.platform === 'win32') {
    const standIn = dockerExeStandIn(location);
    return {
      program: standIn.program,
      slowOnceChecked: async () => {
        await waitFor(
          `the engine checks of ${name}`,
          () => standIn.calls().some(call => call.text === 'version'),
          60_000,
        );
        standIn.steer({delay: String(seconds)});
      },
      remove: () => {
        standIn.remove();
      },
    };
  }
  writeFileSync(
    location,
    `#!/bin/sh\ncase "$1" in --version|version) exec docker "$@";; esac\nsleep ${String(seconds)}\nexec docker "$@"\n`,
    {mode: 0o755},
  );
  return {
    program: location,
    slowOnceChecked: () => Promise.resolve(),
    remove: () => {
      rmSync(location, {force: true});
    },
  };
}

/** What `/tmp/created` holds in container `containerId`, written by the configuration's postCreateCommand. */
async function markerOf(containerId: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'cat',
    '/tmp/created',
  ]);
  return stdout.trim();
}

/** The ids of every container the engine has, running or not. */
async function containerIds(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', ['ps', '--all', '--quiet']);
  return stdout.split('\n').filter(line => line !== '');
}

/** The text the pre-reload progress shows once its link is rendered (S087). */
const PRE_RELOAD_TOAST = 'Reading Dev Container Configuration (show log)';

/**
 * Sets the setting `key` to a program that does not exist, runs Reopen in Container twice and answers each pre-flight
 * dialog with Cancel: the dialog names the program, the window stays local and nothing is made.
 */
async function bogusDockerPathShowsDialog(
  key: string,
  label: string,
): Promise<void> {
  const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker');
  const folder = devContainerFolder(`gate-docker-${label}`, {
    name: 'Gate Eight',
  });
  await setUserSetting(key, bogus);
  try {
    const name = await openFolderWindow(folder);
    const volumes = await dockerVolumes();
    const activated = activations(name);
    const shown = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // The command waits on its dialog, so it's answered before the command is awaited.
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialogReading(name);
      shown.push(dialog);
      await answerDialog(name, 'Cancel');
      await running;
    }
    console.log(
      `containers-09 row 8: the dialog's buttons in DOM order: ${JSON.stringify(shown[0]?.buttons)}`,
    );
    const expectedDialog: DialogReading = {
      message: 'Docker version 17.12.0 or later required.',
      details: `Command not found: '${bogus}'. Check the license for details.`,
      buttons: coreButtons(['License', 'Cancel', 'Install']),
      primary: 'Install',
      kind: 'error',
    };
    deepStrictEqual(
      {
        dialogs: shown,
        activated: activations(name),
        remoteName: (await windowState(name)).remoteName,
        containers: await devContainersOf(folder),
        volumes: await dockerVolumes(),
      },
      {
        dialogs: [expectedDialog, expectedDialog],
        activated,
        remoteName: null,
        containers: [],
        volumes,
      },
    );
    await closeWindow(name);
  } finally {
    await setUserSetting(key, undefined);
  }
}

describe('Dev Containers release 1 gate rows (card containers-09)', function () {
  this.timeout(600_000);

  it('F-0201 AC-2, F-0401 AC-13 (gate-row-8): a bogus dockerPath shows the pre-flight dialog before any reload, twice, and changes nothing', async () => {
    await bogusDockerPathShowsDialog('dev.containers.dockerPath', 'new');
  });

  it('F-0102 AC-9, F-0201 AC-2 (gate-row-8-legacy): a bogus remote.containers.dockerPath shows the same pre-flight dialog, quoting the path, and Cancel leaves the window local', async () => {
    await bogusDockerPathShowsDialog('remote.containers.dockerPath', 'legacy');
  });

  it('F-0102 AC-8, AC-31 (gate-row-8-both): a bogus remote.containers.dockerPath beside a dev.containers.dockerPath of docker, which is the default, connects with no dialog: the new key wins when it equals its default', async () => {
    const folder = devContainerFolder('gate-docker-both', {name: 'Gate Both'});
    await setUserSetting(
      'remote.containers.dockerPath',
      path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker'),
    );
    await setUserSetting('dev.containers.dockerPath', 'docker');
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const outcome = {
        remoteName: (await windowState(name)).remoteName,
        containers: (await devContainersOf(folder)).length,
        dialog: await dialogOf(name),
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        remoteName: 'dev-container',
        containers: 1,
        dialog: undefined,
      });
    } finally {
      await setUserSetting('remote.containers.dockerPath', undefined);
      await setUserSetting('dev.containers.dockerPath', undefined);
      await removeContainers(folder);
    }
  });

  it('F-0102 AC-25 (gate-row-8-workspace): per BR-12 a bogus remote.containers.dockerPath set only in the folder’s .vscode/settings.json is ignored: the connect proceeds with the normal Docker and shows no dialog', async () => {
    const folder = devContainerFolder('gate-docker-workspace', {
      name: 'Gate Workspace',
    });
    mkdirSync(path.join(folder, '.vscode'), {recursive: true});
    writeFileSync(
      path.join(folder, '.vscode', 'settings.json'),
      JSON.stringify({
        'remote.containers.dockerPath': path.join(
          variable('HARNESS_RUN_FOLDER'),
          'no-such-docker',
        ),
      }),
    );
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const outcome = {
        remoteName: (await windowState(name)).remoteName,
        containers: (await devContainersOf(folder)).length,
        dialog: await dialogOf(name),
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        remoteName: 'dev-container',
        containers: 1,
        dialog: undefined,
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0401 AC-3, AC-15, F-0504 AC-1 (gate-row-1): Reopen in Container on an image configuration connects, and the title and indicator name the container; with the other Dev Containers installed but disabled, ours works and warns of nothing (F-0101 AC-18)', async () => {
    // The other Dev Containers is installed in this launch's extensions folder, and disabled, so the API doesn't see it.
    const otherInstalled = readdirSync(
      variable('HARNESS_EXTENSIONS_FOLDER'),
    ).some(entry => entry.startsWith('ms-vscode-remote.remote-containers'));
    const otherEnabled = await extensionPresent(
      'local',
      'ms-vscode-remote.remote-containers',
    );
    const folder = devContainerFolder('gate-image', {name: 'Gate One'});
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    const state = await windowState(name);
    const title = withoutAdministratorMark(await windowTitle(name));
    const indicator = await statusItem(name, 'status.host');
    await new Promise(resolve => setTimeout(resolve, 10_000));
    const centre = await notificationCentre(name);
    await inWindow(name, 'acceptance.agent.writeFile', 'gate-probe', 'x');
    const containers = await devContainersOf(folder);
    const containerId = containers[0] ?? '';
    const {stdout: probe} = await execFileAsync('docker', [
      'exec',
      containerId,
      'cat',
      '/workspaces/gate-image/gate-probe',
    ]);
    const {stdout: labels} = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{index .Config.Labels "devcontainer.local_folder"}}|{{index .Config.Labels "devcontainer.config_file"}}',
      containerId,
    ]);
    const registered = await commandsOf(name, 'remote-containers.');
    deepStrictEqual(
      {
        otherInstalled,
        otherEnabled,
        remoteName: state.remoteName,
        folders: state.folders.map(folderUri => {
          const decoded = decodeURIComponent(folderUri);
          return (
            decoded.startsWith('vscode-remote://dev-container+') &&
            decoded.endsWith('/workspaces/gate-image')
          );
        }),
        title,
        indicator,
        centre,
        containerCount: containers.length,
        probe,
        labels: labels.trim(),
        reopenRegistered: registered.includes(
          'remote-containers.reopenInContainer',
        ),
      },
      {
        otherInstalled: true,
        otherEnabled: false,
        remoteName: 'dev-container',
        folders: [true],
        title: `[gate-image [Dev Container: Gate One${engineSuffix()}]]`,
        indicator: {
          text: containerLabel('Gate One'),
          ariaLabel: `remote  ${containerLabel('Gate One')}`,
          hover: `Editing on Dev Container: Gate One${engineSuffix()}`,
        },
        centre: [],
        containerCount: 1,
        probe: 'x',
        labels: `${recordedFolderOf(folder)}|${path.join(recordedFolderOf(folder), '.devcontainer', 'devcontainer.json')}`,
        reopenRegistered: true,
      },
    );
    await closeWindow(name);
  });

  it('F-0412 AC-11 (gate-row-7): a Dockerfile that fails to build on Reopen shows F-0410’s dialog with Retry, Edit and More Actions..., and makes no container', async () => {
    const folder = devContainerFolder('gate-build', {
      name: 'Gate Seven',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN false\n`,
    );
    const name = await openFolderWindow(folder);
    try {
      await reopenStarted(name);
      const dialog = await waitForDialogReading(name, 300_000);
      const title = withoutAdministratorMark(await windowTitle(name));
      const indicator = (await statusItem(name, 'status.host')).text;
      const containers = await devContainersOf(folder);
      await answerDialog(name, 'More Actions...');
      const pick = await waitForQuickPick(name, 30_000);
      deepStrictEqual(
        {
          dialog,
          title,
          indicator,
          containers,
          pick,
        },
        {
          dialog: recoveryDialog('An error occurred setting up the container.'),
          title: '[gate-build]',
          indicator: 'Opening Remote...',
          containers: [],
          pick: {
            placeholder: 'Pick an action to help resolve the problem.',
            items: [
              'Reload Window',
              'Edit devcontainer.json Locally',
              'Open Recent...',
              'Open Documentation',
            ],
          },
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('ruling (c) (P1), containers-24: with a Docker whose engine check is quick and whose other calls answer after a second, the Reading Dev Container Configuration toast is on screen before the window reloads, and then it connects', async function () {
    skipUntilEngineFakes(this);
    const slow = slowDocker('slow-docker', 1);
    const folder = devContainerFolder('gate-slow', {name: 'Gate Slow'});
    await setUserSetting('dev.containers.dockerPath', slow.program);
    try {
      const name = await openFolderWindow(folder);
      await Promise.all([
        reopenInContainer(name),
        slow.slowOnceChecked(),
        waitFor(
          `the toast ${PRE_RELOAD_TOAST} before the reload`,
          async () => {
            try {
              return (await notifications(name)).includes(PRE_RELOAD_TOAST);
            } catch {
              return false;
            }
          },
          30_000,
        ),
      ]);
      deepStrictEqual(
        {
          remoteName: (await windowState(name)).remoteName,
          containers: (await devContainersOf(folder)).length,
        },
        {remoteName: 'dev-container', containers: 1},
      );
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      slow.remove();
    }
  });

  it('F-0408 AC-7 (c114-cancel-part): Cancel on the Reading Dev Container Configuration toast, shown with a primary Cancel, removes it, and the window does not reload, no container is made and no other notification or dialog shows', async function () {
    skipUntilEngineFakes(this);
    const slow = slowDocker('slow-docker-8', 8);
    const folder = devContainerFolder('c114-cancel', {name: 'Cancel Reading'});
    await setUserSetting('dev.containers.dockerPath', slow.program);
    try {
      const name = await openFolderWindow(folder);
      await new Promise(resolve => setTimeout(resolve, 3000));
      await inWindow(name, 'notifications.clearAll');
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await slow.slowOnceChecked();
      await waitFor(
        `the toast ${PRE_RELOAD_TOAST}`,
        async () => (await notifications(name)).includes(PRE_RELOAD_TOAST),
        30_000,
      );
      const buttons = await notificationButtons(name, PRE_RELOAD_TOAST);
      await answerNotification(name, PRE_RELOAD_TOAST, 'Cancel');
      await running;
      await new Promise(resolve => setTimeout(resolve, 12_000));
      deepStrictEqual(
        {
          buttons,
          toasts: await notifications(name),
          centre: await notificationCentre(name),
          dialog: await dialogOf(name),
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
        },
        {
          buttons: ['Cancel'],
          toasts: [],
          centre: [],
          dialog: undefined,
          remoteName: null,
          containers: [],
        },
      );
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      slow.remove();
    }
  });

  it('ruling (c) (P2), containers-24: with the plain docker, Reopen in Container connects, and what shows before the reload is not asserted', async () => {
    const folder = devContainerFolder('gate-plain', {name: 'Gate Plain'});
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    deepStrictEqual(
      {
        remoteName: (await windowState(name)).remoteName,
        containers: (await devContainersOf(folder)).length,
      },
      {remoteName: 'dev-container', containers: 1},
    );
    await closeWindow(name);
  });

  it('F-0405 AC-4, AC-5, AC-6 (gate-row-5): Rebuild Container in a dev container window reloads the same window onto a new container, whose postCreateCommand ran again, with no confirmation and no notice', async () => {
    const folder = devContainerFolder('gate-rebuild', {
      name: 'Gate Rebuild',
      postCreateCommand: 'date +%s%N > /tmp/created',
    });
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    const [first = ''] = await devContainersOf(folder);
    const before = await markerOf(first);
    await reopenInContainer(
      name,
      300_000,
      'remote-containers.rebuildContainer',
    );
    await new Promise(resolve => setTimeout(resolve, 10_000));
    const containers = await devContainersOf(folder);
    const [second = ''] = containers;
    const remaining = await containerIds();
    const after = await markerOf(second);
    const centre = await notificationCentre(name);
    deepStrictEqual(
      {
        containerCount: containers.length,
        replaced: second !== first,
        oldRemoved: !remaining.some(remainingId =>
          first.startsWith(remainingId),
        ),
        markerRewritten: after !== before && after !== '',
        remoteName: (await windowState(name)).remoteName,
        centre,
      },
      {
        containerCount: 1,
        replaced: true,
        oldRemoved: true,
        markerRewritten: true,
        remoteName: 'dev-container',
        centre: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0405 AC-8 (gate-row-5b): Rebuild Without Cache and Reopen in Container in a local window opens the folder in a new container', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'gate-rebuild');
    const [second = ''] = await devContainersOf(folder);
    const before = await markerOf(second);
    const name = await openFolderWindow(folder);
    await reopenInContainer(
      name,
      300_000,
      'remote-containers.rebuildNoCacheAndReopenInContainer',
    );
    const containers = await devContainersOf(folder);
    const [third = ''] = containers;
    const after = await markerOf(third);
    deepStrictEqual(
      {
        remoteName: (await windowState(name)).remoteName,
        containerCount: containers.length,
        replaced: third !== second,
        markerRewritten: after !== before && after !== '',
      },
      {
        remoteName: 'dev-container',
        containerCount: 1,
        replaced: true,
        markerRewritten: true,
      },
    );
    await closeWindow(name);
  });

  it('F-0201 AC-37 (t37-part): a relative dockerPath, with ./ or without, is the folder’s own file: the wrapper runs the checks and the setup and the window connects with no dialog; in an empty window the same value is not found, with the dialog and the Docker welcome', async () => {
    const connectedWith: Array<
      [string, boolean | string, boolean | string, string | undefined]
    > = [];
    // The folder's program as folderProgram names it, relative to the folder.
    const relativeProgram =
      process.platform === 'win32' ? 'tools\\dk.exe' : 'tools/dk';
    try {
      for (const spelled of ['', './']) {
        const calls = path.join(
          variable('HARNESS_RUN_FOLDER'),
          `t37-calls-${String(spelled.length)}`,
        );
        const folder = devContainerFolder(
          `gate-wrapper-${String(spelled.length)}`,
          {
            name: 'Wrapper',
          },
        );
        await setUserSetting(
          'dev.containers.dockerPath',
          `${spelled}${folderProgram(folder, calls)}`,
        );
        try {
          const name = await openFolderWindow(folder);
          await reopenInContainer(name);
          const recorded = recordedCalls(calls);
          connectedWith.push([
            (await windowState(name)).remoteName ?? '',
            // Both checks went through the wrapper: the client and structured version queries of the first, the plain version
            // query of the second.
            RECORDS_CALLS
              ? ['--version', 'version --format {{json .}}', 'version'].every(
                  call => recorded.includes(call),
                )
              : NOT_RECORDED,
            RECORDS_CALLS
              ? recorded.some(call => call.startsWith('run '))
              : NOT_RECORDED,
            (await dialogOf(name))?.message,
          ]);
          await closeWindow(name);
        } finally {
          await removeContainers(folder);
        }
      }
      await setUserSetting('dev.containers.dockerPath', relativeProgram);
      await startInWindow('local', 'remote-containers.openFolder');
      const shown = await waitForDialog('local');
      await answerDialog('local', 'Cancel');
      await inWindow('local', 'workbench.view.remote');
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          connectedWith,
          dialog: [shown.message, shown.details],
          welcome: await welcomeText('local', VIEW),
        },
        {
          connectedWith: [
            [
              'dev-container',
              RECORDS_CALLS ? true : NOT_RECORDED,
              RECORDS_CALLS ? true : NOT_RECORDED,
              undefined,
            ],
            [
              'dev-container',
              RECORDS_CALLS ? true : NOT_RECORDED,
              RECORDS_CALLS ? true : NOT_RECORDED,
              undefined,
            ],
          ],
          dialog: [
            'Docker version 17.12.0 or later required.',
            `Command not found: '${relativeProgram}'. Check the license for details.`,
          ],
          welcome:
            'Get started with containers by installing Docker or by visiting the help view. Refresh after installation and startup.',
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('#4508 (t37-after): the row after t37 starts with no dockerPath in the user settings, whether t37 passed or failed', () => {
    deepStrictEqual(
      'dev.containers.dockerPath' in
        (JSON.parse(readUserSettings() ?? '{}') as object),
      false,
    );
  });
});
