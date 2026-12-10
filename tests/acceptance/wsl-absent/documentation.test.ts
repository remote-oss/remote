import {deepStrictEqual} from 'node:assert';
import {existsSync, rmSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  editorProduct,
  inWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {WINDOWS_BROWSER_FILE} from '../windows/external-browser.ts';
import {
  answerDialog,
  answerNotification,
  dialogOf,
  notificationCentre,
  waitForDialog,
} from '../windows/renderer.ts';
import {openedUrls} from '../windows/web-ui-support.ts';
import {
  ERROR,
  INSTALL_PAGE,
  NOT_DETECTED,
  QUIET,
  guardAbsent,
  observe,
  watching,
} from './absent-support.ts';

/** What the editor asks before it opens an address on a site it does not trust yet, which is core's own question. */
const EXTERNAL_SITE = `Do you want ${editorProduct().nameLong} to open the external website?`;

describe('the Documentation button on a machine with no WSL (card #4290, F-6101, F-6208)', function () {
  this.timeout(300_000);

  it('F-6101 AC-11, F-6208 AC-13 (wsl-absent-documentation): the error offers Documentation after Install Now, and pressing it opens the page about installing WSL in the recording browser and changes nothing else', async () => {
    guardAbsent();
    const urls = path.join(variable('HARNESS_RUN_FOLDER'), 'browser-urls');
    if (existsSync(urls)) {
      rmSync(urls);
    }
    const offered = await observe('local', () =>
      inWindow('local', 'remote-wsl.connect'),
    );
    const read = await watching('local');
    await answerNotification('local', NOT_DETECTED, 'Documentation');
    const question = await waitForDialog('local', 30_000);
    await answerDialog('local', 'Open');
    await waitFor(
      'the page in the recording browser',
      () => openedUrls().length > 0,
      30_000,
    ).catch(async (caught: unknown) => {
      const browser = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'browser-bin',
        WINDOWS_BROWSER_FILE,
      );
      throw new Error(
        `${String(caught)}; the recording browser ${existsSync(browser) ? 'exists' : 'is missing'}, the record ${existsSync(urls) ? 'exists' : 'is missing'}, the window shows ${JSON.stringify(await dialogOf('local'))} and holds ${JSON.stringify(await notificationCentre('local'))}`,
        {cause: caught},
      );
    });
    await delay(3000);
    const centre = await notificationCentre('local');
    deepStrictEqual(
      {
        offered: offered.errors,
        asked: question.message.startsWith(EXTERNAL_SITE),
        opened: openedUrls(),
        quiet: await read(),
        errorsLeft: centre.filter(text => text === NOT_DETECTED).length,
        otherNotifications: centre.filter(text => text !== NOT_DETECTED),
      },
      {
        offered: ERROR,
        asked: true,
        opened: [INSTALL_PAGE],
        quiet: QUIET,
        errorsLeft: 0,
        otherNotifications: [],
      },
    );
  });
});
