import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  variable,
  windowState,
} from '../windows/harness.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  paletteRun,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialogReading,
} from '../windows/renderer.ts';

const DOCKER_PATH = 'dev.containers.dockerPath';
const LOCAL = 'local';
/** The palette titles of the two clean ups. */
const CLEAN_CONTAINERS = 'Dev Containers: Clean Up Dev Containers...';
const CLEAN_VOLUMES = 'Dev Containers: Clean Up Dev Volumes...';
/** The page the dialog's Install opens until Docker in WSL can be installed from it. */
const INSTALL_PAGE = 'https://docs.docker.com/engine/install/';

/** A bare name that is on no PATH, and an absolute path that does not exist. */
function missingPrograms(): string[] {
  return [
    'docker-c4902-missing',
    path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-folder', 'docker.exe'),
  ];
}

describe('Dev Containers on Docker Desktop for Windows: a program that is not there (card #4902)', function () {
  this.timeout(600_000);

  before(() => rememberPage(LOCAL));

  afterEach(async () => {
    await pressEscape(LOCAL).catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
  });

  it('F-0905 AC-28 (c4902-clean-up-windows): with dockerPath a bare name that is not on the PATH, or an absolute path that does not exist, Clean Up Dev Containers and Clean Up Dev Volumes each show the offer of Docker in WSL before any picker, and Cancel leaves no picker, dialog or notification', async () => {
    const shown: unknown[] = [];
    for (const program of missingPrograms()) {
      await setUserSetting(DOCKER_PATH, program);
      for (const command of [CLEAN_CONTAINERS, CLEAN_VOLUMES]) {
        await paletteRun(LOCAL, command);
        const dialog = await waitForDialogReading(LOCAL, 60_000);
        const pickerBefore = await quickPickOf(LOCAL);
        await answerDialog(LOCAL, 'Cancel');
        await new Promise(resolve => setTimeout(resolve, 3_000));
        shown.push({
          program,
          command,
          dialog,
          pickerBefore,
          after: [
            await dialogOf(LOCAL),
            await quickPickOf(LOCAL),
            await notifications(LOCAL),
          ],
        });
      }
    }
    deepStrictEqual(
      shown,
      missingPrograms().flatMap(program =>
        [CLEAN_CONTAINERS, CLEAN_VOLUMES].map(command => ({
          program,
          command,
          dialog: missingDockerReading(program),
          pickerBefore: undefined,
          after: [undefined, undefined, []],
        })),
      ),
    );
  });

  it('F-0201 AC-34 (c4902-reopen-windows): Reopen in Container with a missing bare name or absolute path shows the offer of Docker in WSL on every attempt; Install asks to open Docker’s install page, and Cancel leaves the window local with no container', async () => {
    const folder = devContainerFolder('c4902-reopen', {name: 'c4902-reopen'});
    const name = await openFolderWindow(folder);
    try {
      const shown: unknown[] = [];
      for (const program of missingPrograms()) {
        await setUserSetting(DOCKER_PATH, program);
        const attempts: unknown[] = [];
        for (const answer of ['Install', 'Cancel']) {
          const running = inWindow(name, 'remote-containers.reopenInContainer');
          running.catch(() => undefined);
          attempts.push(await waitForDialogReading(name, 60_000));
          await answerDialog(name, answer);
          if (answer === 'Install') {
            // Core asks before it opens a page of another site, and names the page.
            const asked = await waitForDialogReading(name, 30_000);
            attempts.push(asked.details);
            await answerDialog(name, 'Cancel');
          }
          await running.catch(() => undefined);
        }
        shown.push({
          program,
          attempts,
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
        });
      }
      deepStrictEqual(
        shown,
        missingPrograms().map(program => ({
          program,
          attempts: [
            missingDockerReading(program),
            INSTALL_PAGE,
            missingDockerReading(program),
          ],
          remoteName: null,
          containers: [],
        })),
      );
    } finally {
      await closeWindow(name);
    }
  });
});
