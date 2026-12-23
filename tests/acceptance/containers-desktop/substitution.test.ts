/**
 * @fileoverview Variable substitution in a plain Windows window on Docker Desktop (card #5664, F-0304 §12): what
 * `${localEnv:HOME}`, `${localEnv:USERPROFILE}`, `${localWorkspaceFolder}`, its base name and `${devcontainerId}` give,
 * and the dialog of a bare `${localEnv}`.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reopenInContainer,
} from '../windows/harness.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {devcontainerIdOf} from '../windows/devcontainer-id.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  primaryButtonOf,
  waitForDialog,
} from '../windows/renderer.ts';

describe('Variable substitution in a plain Windows window on Docker Desktop (card #5664)', function () {
  this.timeout(900_000);

  it('F-0304 AC-61, AC-65 (c5664-win-plain): with executeInWSL off, HOME is empty, USERPROFILE is the Windows profile, the folder is the label’s Windows path, its base name is the folder’s, and the id is the public computation over the two labels', async () => {
    const folder = devContainerFolder('c5664-win-plain', {
      name: 'c5664-win-plain',
      containerEnv: {
        C5664_HOME: '${localEnv:HOME}',
        C5664_PROFILE: '${localEnv:USERPROFILE}',
        C5664_FOLDER: '${localWorkspaceFolder}',
        C5664_BASE: '${localWorkspaceFolderBasename}',
        C5664_ID: '${devcontainerId}',
      },
    });
    let name: string | undefined;
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId = ''] = await devContainersOf(folder);
      const environment = Object.fromEntries(
        (
          JSON.parse(
            await docker(
              'inspect',
              '--format',
              '{{json .Config.Env}}',
              containerId,
            ),
          ) as string[]
        ).map(line => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
      );
      const labels = JSON.parse(
        await docker(
          'inspect',
          '--format',
          '{{json .Config.Labels}}',
          containerId,
        ),
      ) as Record<string, string>;
      const localFolder = labels['devcontainer.local_folder'] ?? '';
      console.log(
        `acceptance: c5664 plain labels ${JSON.stringify({localFolder, configFile: labels['devcontainer.config_file']})}, id ${String(environment.C5664_ID)}`,
      );
      deepStrictEqual(
        {
          home: environment.C5664_HOME,
          profile: environment.C5664_PROFILE === process.env.USERPROFILE,
          folder: environment.C5664_FOLDER === localFolder,
          windowsForm: /^[a-z]:\\/.test(localFolder),
          base: environment.C5664_BASE === path.basename(folder),
          id:
            environment.C5664_ID ===
            devcontainerIdOf({
              'devcontainer.local_folder': localFolder,
              'devcontainer.config_file':
                labels['devcontainer.config_file'] ?? '',
            }),
        },
        {
          home: 'mutated',
          profile: true,
          folder: true,
          windowsForm: true,
          base: true,
          id: true,
        },
        `labels ${JSON.stringify({localFolder, configFile: labels['devcontainer.config_file']})}, USERPROFILE ${String(process.env.USERPROFILE)}, container values ${JSON.stringify(environment)}`,
      );
    } finally {
      if (name !== undefined) {
        await closeWindow(name);
      }
      await removeContainers(folder);
    }
  });

  it('F-0304 AC-64 (c5664-win-bare): a bare ${localEnv} with executeInWSL off shows the read failure naming the file with a backslash, with Show Log primary and Cancel', async () => {
    const folder = devContainerFolder('c5664-win-bare', {
      name: 'c5664-win-bare',
      containerEnv: {C5664_BARE: '${localEnv}'},
    });
    let name: string | undefined;
    try {
      name = await openFolderWindow(folder);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialog = await waitForDialog(name, 120_000);
      const primary = await primaryButtonOf(name);
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {
          details: dialog.details,
          buttons: [...dialog.buttons],
          primary,
        },
        {
          details:
            "Failed to read Dev Container configuration '.devcontainer\\devcontainer.json' file.",
          buttons: coreButtons(['Cancel', 'Show Log']),
          primary: 'Show Log',
        },
      );
    } finally {
      if (name !== undefined) {
        await closeWindow(name);
      }
      await removeContainers(folder);
    }
  });
});
