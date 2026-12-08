import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {environmentOf, variable} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  paletteRun,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

const DOCKER_PATH = 'dev.containers.dockerPath';
const LOCAL = 'local';
/** The palette titles of the two clean ups: core's own error dialog shows for a command run from the palette. */
const CLEAN_CONTAINERS = 'Dev Containers: Clean Up Dev Containers...';
const CLEAN_VOLUMES = 'Dev Containers: Clean Up Dev Volumes...';

describe('Dev Containers on Docker Desktop for Windows: a program that is not there (card #4114)', function () {
  this.timeout(600_000);

  before(() => rememberPage(LOCAL));

  afterEach(async () => {
    await pressEscape(LOCAL).catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
  });

  it('F-0905 AC-28 (c4114-missing-docker): with dockerPath a bare name that is not on the PATH, or an absolute path that does not exist, Clean Up Dev Containers ends in an error dialog whose detail says so, and Clean Up Dev Volumes shows nothing', async () => {
    const bare = 'docker-c4114-missing';
    const absolute = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'no-such-folder',
      'docker.exe',
    );
    const searchPath = (await environmentOf(LOCAL, 'PATH')) ?? '';
    const shown: unknown[] = [];
    for (const program of [bare, absolute]) {
      await setUserSetting(DOCKER_PATH, program);
      await paletteRun(LOCAL, CLEAN_CONTAINERS);
      const dialog = await waitForDialog(LOCAL, 60_000);
      await answerDialog(LOCAL, 'OK');
      await paletteRun(LOCAL, CLEAN_VOLUMES);
      await new Promise(resolve => setTimeout(resolve, 5_000));
      shown.push({
        message: dialog.message,
        details: dialog.details,
        afterVolumes: [
          await dialogOf(LOCAL),
          await quickPickOf(LOCAL),
          await notifications(LOCAL),
        ],
      });
    }
    const message =
      "Command 'Dev Containers: Clean Up Dev Containers...' resulted in an error";
    deepStrictEqual(shown, [
      {
        message,
        details: `Exectuable '${bare}' not found on PATH '${searchPath}'.`,
        afterVolumes: [undefined, undefined, []],
      },
      {
        message,
        details: `A system error occurred (spawn ${absolute} ENOENT)`,
        afterVolumes: [undefined, undefined, []],
      },
    ]);
  });
});
