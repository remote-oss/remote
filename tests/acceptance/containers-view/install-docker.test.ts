/**
 * @fileoverview "Dev Containers: Install Docker" on a Linux client (card containers-201, F-0203): the palette lists it,
 * running it opens Docker's install page and nothing else, whatever the Docker CLI setting says and however often it
 * runs, and the "installing Docker" link of the view's welcome text does the same. The rows run on Linux only: on
 * Windows and macOS the command downloads an installer, which the platform groups' unit rows cover.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  containersLog,
  editorProduct,
  devContainerFolder,
  inWindow,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  pressEscape,
  quickPickOf,
  statusItem,
  waitForDialog,
  welcomeLink,
  welcomeLinks,
  windowTitle,
} from '../windows/renderer.ts';
import {VIEW} from '../windows/dev-containers-view.ts';
import {readStateDatabase} from '../windows/state-database.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The command, and the page of Docker's engine install it opens on Linux. */
const INSTALL_DOCKER = 'remote-containers.installDocker';
const INSTALL_PAGE = 'https://docs.docker.com/engine/install/';

/** The start of the notification that a folder with a configuration shows, which is not this command's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

/** What the editor asks before it opens an address on a site it does not trust yet, which is core's own question, not the extension's. */
const EXTERNAL_SITE = `Do you want ${editorProduct().nameLong} to open the external website?`;

/** The keys of the launch's global state that name Dev Containers, and what they hold. */
function storedByExtension(): Array<[string, string]> {
  const file = path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'state.vscdb',
  );
  return existsSync(file)
    ? readStateDatabase(file, database =>
        (
          database
            .prepare(
              "SELECT key, value FROM ItemTable WHERE key LIKE '%remote-containers%' ORDER BY key",
            )
            .all() as Array<{key: string; value: string}>
        ).map((each): [string, string] => [each.key, each.value]),
      )
    : [];
}

/** What a window shows of itself: its title, its indicator, its remote and folders, the windows there are, and what it shows besides. */
async function standing(name: string) {
  return {
    title: await windowTitle(name),
    indicator: (await statusItem(name, 'status.host')).text,
    state: await windowState(name),
    windows: windowNames(),
    notices: await notifications(name),
    dialog: await dialogOf(name),
    pick: await quickPickOf(name),
  };
}

describe('Install Docker on a Linux client (card containers-201)', function () {
  this.timeout(300_000);

  before(function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
  });

  beforeEach(() => {
    installBrowser();
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  it('F-0203 AC-1 (c201-palette): the Command Palette lists Dev Containers: Install Docker with that title', async () => {
    const found = await paletteItems('local', 'Dev Containers: Install Docker');
    await pressEscape('local');
    deepStrictEqual(
      found.filter(label => label === 'Dev Containers: Install Docker'),
      ['Dev Containers: Install Docker'],
    );
  });

  it('F-0203 AC-7, AC-17, AC-18, AC-23, AC-24 (c201-link): the command opens Docker’s install page once per run and nothing else, with a Docker CLI that resolves and with one that does not, and the window stays as it was', async () => {
    const before = await standing('local');
    const stored = storedByExtension();
    const asked: string[] = [];
    const logged: string[][] = [];
    async function invoked(): Promise<void> {
      const mark = containersLog().length;
      await startInWindow('local', INSTALL_DOCKER);
      const question = await waitForDialog('local', 30_000);
      asked.push(`${question.message} ${question.details}`.trim());
      await answerDialog('local', 'Open');
      await new Promise(resolve => setTimeout(resolve, 1000));
      logged.push(containersLog().slice(mark));
    }
    await invoked();
    await invoked();
    // The setting's own change makes the view read the engine again, which logs: the third run is measured after that.
    await setUserSetting('dev.containers.dockerPath', '/nonexistent/docker');
    await new Promise(resolve => setTimeout(resolve, 5000));
    await invoked();
    await waitFor('the three links', () => openedUrls().length >= 3, 30_000);
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [
        asked.map(each => each.startsWith(EXTERNAL_SITE)),
        openedUrls(),
        await standing('local'),
        logged,
        storedByExtension(),
      ],
      [
        [true, true, true],
        [INSTALL_PAGE, INSTALL_PAGE, INSTALL_PAGE],
        before,
        [[], [], []],
        stored,
      ],
    );
  });

  it('F-0203 AC-9, AC-22 (c201-welcome): with the Docker CLI unreachable the welcome text of the view links installing Docker, and the link opens the same page once with no notification or dialog', async () => {
    await setUserSetting('dev.containers.dockerPath', '/nonexistent/docker');
    const name = await openFolderWindow(
      devContainerFolder('c201-welcome', {name: 'Install Docker'}),
    );
    try {
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        'the welcome links',
        async () =>
          (await welcomeLinks(name, VIEW).catch((): string[] => [])).includes(
            'installing Docker',
          ),
        60_000,
      );
      await welcomeLink(name, VIEW, 'installing Docker');
      const question = await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor('the link', () => openedUrls().length >= 1, 30_000);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          question.message.startsWith(EXTERNAL_SITE),
          openedUrls(),
          (await notifications(name)).filter(
            text => !text.startsWith(REOPEN_NOTIFICATION),
          ),
          await dialogOf(name),
        ],
        [true, [INSTALL_PAGE], [], undefined],
      );
    } finally {
      await closeWindow(name);
    }
  });
});
