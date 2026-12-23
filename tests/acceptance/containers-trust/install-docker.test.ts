/**
 * @fileoverview "Dev Containers: Install Docker" in a folder that is not trusted (card containers-201, F-0203 AC-1,
 * AC-10): the Command Palette lists it, and running it opens Docker's install page as in a trusted folder, with no trust
 * question of the extension's. The row runs on Linux only: on Windows and macOS the command downloads an installer.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdirSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {
  activations,
  openFolderWindow,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  editorProduct,
  inWindow,
  isTrusted,
  runLabelArguments,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  pressEscape,
  titleActions,
  waitForDialog,
  welcomeLink,
  welcomeLinks,
  welcomeText,
} from '../windows/renderer.ts';
import {docker, rowsWhen, VIEW} from '../windows/dev-containers-view.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The command, and the page of Docker's engine install it opens on Linux. */
const INSTALL_DOCKER = 'remote-containers.installDocker';
const INSTALL_PAGE = 'https://docs.docker.com/engine/install/';

/** What the editor asks before it opens an address on a site it does not trust yet, which is core's own question. */
const EXTERNAL_SITE = `Do you want ${editorProduct().nameLong} to open the external website?`;

/** The start of the welcome text of a view whose Docker connection is unreachable. */
const DOCKER_WELCOME_START =
  'Get started with containers by installing Docker or by visiting the help view.';

/** How long a re-check of Docker may take to change the view, in milliseconds (F-0901 7.E1). */
const RECHECK_MILLISECONDS = 3_000;

/** The start of the notification that a folder with a configuration shows, which is not this command's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

describe('Install Docker in an untrusted folder (card containers-201)', function () {
  this.timeout(300_000);

  before(function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
  });

  it('F-0203 AC-1, AC-10 (c201-untrusted): in a folder that is not trusted the Command Palette lists the command, and running it opens Docker’s install page with no trust question', async () => {
    installBrowser();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const name = await openFolderWindow(
      devContainerFolder('c201-untrusted', {name: 'Untrusted'}),
    );
    try {
      const trusted = await isTrusted(name);
      const listed = (
        await paletteItems(name, 'Dev Containers: Install Docker')
      ).filter(label => label === 'Dev Containers: Install Docker');
      await pressEscape(name);
      await startInWindow(name, INSTALL_DOCKER);
      const question = await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor('the link', () => openedUrls().length >= 1, 30_000);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          trusted,
          listed,
          question.message.startsWith(EXTERNAL_SITE),
          openedUrls(),
          (await notifications(name)).filter(
            text => !text.startsWith(REOPEN_NOTIFICATION),
          ),
          await dialogOf(name),
        ],
        [
          false,
          ['Dev Containers: Install Docker'],
          true,
          [INSTALL_PAGE],
          [],
          undefined,
        ],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-0203 AC-37 (c5531-refresh-restricted): in a Restricted Mode window whose view shows the no-Docker welcome, Refresh with the CLI still missing checks again with no notification and no address, the CLI appearing changes nothing until a click, and the next Refresh shows the container list with no reload', async function () {
    skipUntilEngineFakes(this);
    installBrowser();
    const holder = path.join(variable('HARNESS_RUN_FOLDER'), 'c5531-refresh');
    mkdirSync(holder, {recursive: true});
    const program = path.join(holder, 'docker');
    const container = runScopedName('c5531-listed');
    await docker(
      'run',
      '-d',
      '--name',
      container,
      ...runLabelArguments(),
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '600',
    );
    await setUserSetting('dev.containers.dockerPath', program);
    try {
      const name = await openFolderWindow(
        devContainerFolder('c5531-refresh', {name: 'Refresh Restricted'}),
      );
      try {
        const trusted = await isTrusted(name);
        await inWindow(name, 'workbench.view.remote');
        await waitFor(
          'the Docker welcome text',
          async () =>
            ((await welcomeText(name, VIEW).catch(() => undefined)) ?? '')
              .replace(/\s+/g, ' ')
              .startsWith(DOCKER_WELCOME_START),
          60_000,
        );
        const addresses = openedUrls().length;
        const activated = activations(name);
        await welcomeLink(name, VIEW, 'Refresh');
        await new Promise(resolve => setTimeout(resolve, RECHECK_MILLISECONDS));
        const stillMissing = [
          await titleActions(name, VIEW),
          (await welcomeText(name, VIEW))?.replace(/\s+/g, ' ').trim(),
          await welcomeLinks(name, VIEW),
        ];
        const addressesAfterFirst = openedUrls().length - addresses;
        symlinkSync(
          execFileSync('which', ['docker'], {encoding: 'utf8'}).trim(),
          program,
        );
        await new Promise(resolve => setTimeout(resolve, 10_000));
        const untouched = (await welcomeText(name, VIEW))
          ?.replace(/\s+/g, ' ')
          .startsWith(DOCKER_WELCOME_START);
        await welcomeLink(name, VIEW, 'Refresh');
        const landed = (
          await rowsWhen(name, rows =>
            rows.some(each => each.description === container),
          )
        ).some(each => each.description === container);
        await waitFor(
          'the welcome text to go',
          async () => (await welcomeText(name, VIEW)) === undefined,
          RECHECK_MILLISECONDS,
        );
        deepStrictEqual(
          [
            trusted,
            stillMissing,
            addressesAfterFirst,
            untouched,
            landed,
            activations(name) === activated,
            (await notifications(name)).filter(
              text => !text.startsWith(REOPEN_NOTIFICATION),
            ),
            openedUrls().length - addresses,
          ],
          [
            false,
            [
              [],
              `${DOCKER_WELCOME_START} Refresh after installation and startup.`,
              ['installing Docker', 'help view', 'Refresh'],
            ],
            0,
            true,
            true,
            true,
            [],
            0,
          ],
        );
      } finally {
        await closeWindow(name);
      }
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      rmSync(holder, {recursive: true, force: true});
      await docker('rm', '-f', container).catch(() => undefined);
    }
  });
});
