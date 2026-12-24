/**
 * @fileoverview The launch `containers-dwsl` (card #5944): Docker Desktop's engine reached from its default distro, and a
 * Remote - WSL window on a folder of that distro that has Dev Containers' commands.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  commandsOf,
  windowNames,
  variable,
} from '../windows/harness.ts';
import {
  DESKTOP_DISTRO,
  indicatorSettled,
  inDesktopDistro,
  openWslFolder,
} from './desktop-wsl-support.ts';

describe('Dev Containers in a Remote - WSL window on Docker Desktop (card #5944)', function () {
  this.timeout(900_000);

  it('tooling-5944 (c5944-desktop-wsl): the distro’s Docker is Docker Desktop, and a Remote - WSL window on a folder of it shows the distro and has the command that reopens it in a container', async () => {
    const folder = '/tmp/c5944-desktop-wsl';
    inDesktopDistro('rm', '-rf', folder);
    inDesktopDistro('mkdir', '-p', `${folder}/.devcontainer`);
    inDesktopDistro(
      'sh',
      '-c',
      `printf '%s' '{"image": "${variable('HARNESS_DEVCONTAINER_IMAGE')}"}' > ${folder}/.devcontainer/devcontainer.json`,
    );
    const configuration = inDesktopDistro(
      'sh',
      '-c',
      'cat "$HOME/.docker/config.json" 2>/dev/null || echo none',
    );
    console.log(`the distro's ~/.docker/config.json: ${configuration}`);
    const window = 'c5944-desktop-wsl';
    try {
      let opened = true;
      const name = await openWslFolder(folder).catch(() => {
        opened = false;
        return undefined;
      });
      const read = {
        engine: inDesktopDistro(
          'docker',
          'info',
          '--format',
          '{{.OperatingSystem}}',
        ),
        opened,
        indicator: name === undefined ? '' : await indicatorSettled(name),
        reopens:
          name !== undefined &&
          (await commandsOf(name, 'remote-containers.')).includes(
            'remote-containers.reopenInContainer',
          ),
      };
      console.log(`what the window read: ${JSON.stringify(read)}`);
      deepStrictEqual(read, {
        engine: 'Docker Desktop',
        opened: true,
        indicator: `WSL: ${DESKTOP_DISTRO}`,
        reopens: true,
      });
    } finally {
      if (windowNames().includes(window)) {
        await closeWindow(window);
      }
      inDesktopDistro('rm', '-rf', folder);
    }
  });
});
