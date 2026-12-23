/**
 * @fileoverview Variable substitution with `dev.containers.executeInWSL` on, the engine being the WSL distro's (card
 * #5664, F-0304 §12): `${localEnv:HOME}` and `${localEnv:USERPROFILE}`, `${localWorkspaceFolder}` against the label,
 * and `${devcontainerId}` over the two labels.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  reopenInContainer,
} from '../windows/harness.ts';
import {
  DISTRO,
  homeInDistro,
  inDistro,
  labelOf,
  mountPathOf,
} from '../windows/distro-engine.ts';
import {devcontainerIdOf} from '../windows/devcontainer-id.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';

describe('Variable substitution with executeInWSL, the distro’s own engine (card #5664)', function () {
  this.timeout(900_000);

  it('F-0304 AC-29, AC-62, AC-65 (c5664-win-execinwsl): HOME is the distro user’s home and USERPROFILE is empty, the folder is its /mnt path while the label keeps the Windows path, and the id is the public computation over the two labels', async () => {
    const folder = devContainerFolder('c5664-win-execinwsl', {
      name: 'c5664-win-execinwsl',
      containerEnv: {
        C5664_HOME: '${localEnv:HOME}',
        C5664_PROFILE: '${localEnv:USERPROFILE}',
        C5664_FOLDER: '${localWorkspaceFolder}',
        C5664_ID: '${devcontainerId}',
      },
    });
    const label = labelOf(folder);
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
    let name: string | undefined;
    let containerId = '';
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      containerId = await inDistro(
        'ps',
        '-q',
        '--filter',
        `label=devcontainer.local_folder=${label}`,
      );
      const environment = Object.fromEntries(
        (
          JSON.parse(
            await inDistro(
              'inspect',
              containerId,
              '--format',
              '{{json .Config.Env}}',
            ),
          ) as string[]
        ).map(line => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
      );
      const labels = JSON.parse(
        await inDistro(
          'inspect',
          containerId,
          '--format',
          '{{json .Config.Labels}}',
        ),
      ) as Record<string, string>;
      console.log(
        `acceptance: c5664 execinwsl labels ${JSON.stringify({localFolder: labels['devcontainer.local_folder'], configFile: labels['devcontainer.config_file']})}, id ${String(environment.C5664_ID)}`,
      );
      deepStrictEqual(
        {
          home: environment.C5664_HOME,
          profile: environment.C5664_PROFILE,
          folder: environment.C5664_FOLDER,
          label: labels['devcontainer.local_folder'],
          id:
            environment.C5664_ID ===
            devcontainerIdOf({
              'devcontainer.local_folder':
                labels['devcontainer.local_folder'] ?? '',
              'devcontainer.config_file':
                labels['devcontainer.config_file'] ?? '',
            }),
        },
        {
          home: await homeInDistro(),
          profile: 'mutated',
          folder: mountPathOf(label),
          label,
          id: true,
        },
        `labels ${JSON.stringify({localFolder: labels['devcontainer.local_folder'], configFile: labels['devcontainer.config_file']})}, container values ${JSON.stringify(environment)}`,
      );
    } finally {
      await setUserSetting('dev.containers.executeInWSL', undefined);
      await setUserSetting('dev.containers.executeInWSLDistro', undefined);
      if (containerId !== '') {
        await inDistro('rm', '-f', containerId);
      }
      if (name !== undefined) {
        await closeWindow(name);
      }
    }
  });
});
