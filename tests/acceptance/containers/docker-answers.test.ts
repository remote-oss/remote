/**
 * @fileoverview F-0202's rows of how the CLI's answer to the fresh-open check decides (card #5607): the exit status
 * alone, a missing CLI, a malformed configuration, a podman whose answer fails, and the daemon answering again.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  variable,
  windowState,
} from '../windows/harness.ts';
import {
  answerNotification,
  notificationCentre,
  paletteRun,
  statusBarText,
  windowTitle,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {coreButtons, skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {scriptProgram} from '../windows/script-program.ts';
import {type DockerStandIn, standInDocker} from '../windows/docker-stand-in.ts';
import {
  ENGINE_DIALOG,
  engineDialogOf,
  reopenFromPalette,
} from './engine-dialog-support.ts';
import {NOTICE_START, showsNotice} from './resolve-support.ts';

/** The texts of F-0202's notices and dialogs: S332 (Docker is starting), S143 and S226. */
const FEATURE_STRINGS = [
  'Starting Docker',
  'Docker returned an error.',
  'Make sure the Docker daemon is running.',
];

/** The notifications of window `name`, toasts and those in the notification centre, that hold a text of F-0202 (S332, S143, S226). */
async function featureNotices(name: string): Promise<string[]> {
  return (await notificationCentre(name)).filter(text =>
    FEATURE_STRINGS.some(each => text.includes(each)),
  );
}

/** A podman that answers its version and fails every other query as a podman with no socket does. */
const PODMAN = `if [ "$1" = --version ]; then echo 'podman version 4.9.3'; exit 0; fi
echo 'Error: unable to connect to Podman socket: dial unix /run/user/1000/podman/podman.sock: connect: connection refused' >&2
exit 125`;

describe('the answers of the Docker CLI to the fresh-open check (card #5607)', function () {
  this.timeout(600_000);

  let docker: DockerStandIn;

  beforeEach(async () => {
    docker = standInDocker('answers');
    docker.steer({});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    docker.remove();
  });

  it('F-0202 AC-35 (c5607-zero-no-daemon): an answer that exits 0 while reporting no daemon is a pass, and the flow goes on to connect', async function () {
    skipUntilEngineFakes(this);
    docker.steer({'down-zero': ''});
    const folder = devContainerFolder('c5607-zero', {name: 'C5607 Zero'});
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      deepStrictEqual(
        {
          remoteName: (await windowState(name)).remoteName,
          containers: (await devContainersOf(folder)).length,
          checked: docker.versionCalls() > 0,
        },
        {remoteName: 'dev-container', containers: 1, checked: true},
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-35 (c5607-daemon-nonzero): an answer that reports a daemon but exits non-zero shows the dialog of Docker’s error', async function () {
    skipUntilEngineFakes(this);
    docker.steer({'up-failing': ''});
    const folder = devContainerFolder('c5607-nonzero', {name: 'C5607 Nonzero'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        await engineDialogOf(name, () => reopenFromPalette(name), 'Cancel'),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-43 (c5607-back): after the dialog is dismissed and the daemon answers again, Reopen in Container reloads into the container', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5607-back', {name: 'C5607 Back'});
    const name = await openFolderWindow(folder);
    try {
      const first = await engineDialogOf(
        name,
        () => reopenFromPalette(name),
        'Cancel',
      );
      docker.steer({});
      await reopenInContainer(name);
      const title = await windowTitle(name);
      const indicator = await statusBarText(name, 'status.host');
      deepStrictEqual(
        {
          first,
          title: /^\[?c5607-back \[Dev Container: C5607 Back/.test(title),
          indicator: indicator.startsWith('Dev Container: C5607 Back'),
        },
        {first: ENGINE_DIALOG, title: true, indicator: true},
        `the title is "${title}" and the indicator "${indicator}"`,
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-61 (c5607-malformed): a folder whose devcontainer.json is malformed, with the daemon unreachable, shows the dialog of Docker’s error and no configuration error before it', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5607-malformed', {
      name: 'C5607 Malformed',
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      '{"name": "C5607 Malformed", "image": ',
    );
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        {
          dialog: await engineDialogOf(
            name,
            () => reopenFromPalette(name),
            'Cancel',
          ),
          others: (await notificationCentre(name)).filter(
            text => !text.startsWith(NOTICE_START),
          ),
        },
        {dialog: ENGINE_DIALOG, others: []},
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-62 (c5607-podman-daemon): a dockerPath that names a failing podman shows the dialog of Docker’s error with the host’s Docker daemon running', async function () {
    skipUntilEngineFakes(this);
    const podmanFolder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'answers-podman',
    );
    await setUserSetting(
      'dev.containers.dockerPath',
      scriptProgram(podmanFolder, 'podman', PODMAN),
    );
    const folder = devContainerFolder('c5607-podman', {name: 'C5607 Podman'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        {
          dockerUp:
            spawnSync('docker', ['version', '--format', '{{.Server.Version}}'])
              .status === 0,
          dialog: await engineDialogOf(
            name,
            () => reopenFromPalette(name),
            'Cancel',
          ),
        },
        {dockerUp: true, dialog: ENGINE_DIALOG},
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      rmSync(podmanFolder, {recursive: true, force: true});
    }
  });

  it('F-0202 AC-13 (c5607-no-cli): with a dockerPath that names no program, the three triggers show the missing-CLI dialog and none of this feature’s', async function () {
    skipUntilEngineFakes(this);
    const absent = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'answers-absent',
      'docker',
    );
    await setUserSetting('dev.containers.dockerPath', absent);
    const folder = devContainerFolder('c5607-no-cli', {name: 'C5607 No Cli'});
    const name = await openFolderWindow(folder);
    const missing = {
      ...ENGINE_DIALOG,
      message: 'Docker version 17.12.0 or later required.',
      details: `Command not found: '${absent}'. Check the license for details.`,
      buttons: coreButtons(['License', 'Cancel', 'Install']),
      primary: 'Install',
    };
    const triggers = [
      () => answerNotification(name, NOTICE_START, 'Reopen in Container'),
      () => reopenFromPalette(name),
      () => paletteRun(name, 'Dev Containers: Attach to Running Container...'),
    ];
    try {
      await showsNotice(name, 30_000);
      const seen = [];
      for (const trigger of triggers) {
        seen.push({
          dialog: await engineDialogOf(name, trigger, 'Cancel'),
          notices: await featureNotices(name),
        });
      }
      deepStrictEqual(seen, [
        {dialog: missing, notices: []},
        {dialog: missing, notices: []},
        {dialog: missing, notices: []},
      ]);
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
