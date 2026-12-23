/**
 * @fileoverview The order of the dialogs in an untrusted folder whose Docker daemon is down (F-0202 AC-21, card
 * #5567): core's workspace trust dialog comes first, and the Docker dialog only after "Trust Folder & Continue".
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  isTrusted,
  waitFor,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {type DockerStandIn, standInDocker} from '../windows/docker-stand-in.ts';
import {
  answerDialog,
  answerNotification,
  dialogOf,
} from '../windows/renderer.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';

/** The question core asks of a folder. */
const TRUST_QUESTION = 'Do you trust the authors of the files in this folder?';

/** The Docker dialog of a daemon that is down. */
const ENGINE_ERROR = 'Docker returned an error.';

/** The start of the notification that says the folder holds a configuration. */
const NOTICE_START = 'Folder contains a Dev Container configuration file.';

describe('The trust dialog before the Docker dialog (card #5567, F-0202)', function () {
  this.timeout(600_000);

  let docker: DockerStandIn;

  beforeEach(async () => {
    docker = standInDocker('down-trust');
    docker.steer({down: ''});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    docker.remove();
  });

  it('F-0202 AC-21 (c5567-trust-first): Reopen in Container in an untrusted folder with the daemon down asks core’s trust dialog first, and the Docker dialog follows only after Trust Folder & Continue', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('c5567-trust-first', {
      name: 'C5567 Trust First',
    });
    try {
      const name = await openFolderWindow(folder);
      const untrusted = (await isTrusted(name)) === false;
      await answerNotification(name, NOTICE_START, 'Reopen in Container');
      const order: string[] = [];
      await waitFor(
        'the Docker dialog after the trust dialog',
        async () => {
          const shown = await dialogOf(name);
          if (shown?.message === TRUST_QUESTION && !order.includes('trust')) {
            order.push('trust');
            await answerDialog(name, 'Trust Folder & Continue');
          } else if (
            shown !== undefined &&
            shown.message !== TRUST_QUESTION &&
            order.at(-1) !== shown.message
          ) {
            order.push(shown.message);
          }
          return order.length >= 2;
        },
        120_000,
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {untrusted, order},
        {untrusted: true, order: ['trust', ENGINE_ERROR]},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });
});
