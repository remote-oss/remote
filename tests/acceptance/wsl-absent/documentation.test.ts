import {deepStrictEqual} from 'node:assert';
import {existsSync, rmSync} from 'node:fs';
import path from 'node:path';
import {inWindow, variable, waitFor} from '../windows/harness.ts';
import {answerToast, toastDetails} from '../windows/renderer.ts';
import {openedUrls} from '../windows/web-ui-support.ts';
import {effectsOf} from '../wsl/wsl-support.ts';
import {
  INSTALL_PAGE,
  NOT_DETECTED,
  errorToasts,
  guardAbsent,
} from './absent-support.ts';

describe('the Documentation button on a machine with no WSL (card #4290, F-6202, F-6208)', function () {
  this.timeout(300_000);

  it('F-6202 AC-11, F-6208 AC-13: Documentation opens the page about installing WSL in the recording browser and changes nothing else', async () => {
    guardAbsent();
    const urls = path.join(variable('HARNESS_RUN_FOLDER'), 'browser-urls');
    if (existsSync(urls)) {
      rmSync(urls);
    }
    await inWindow('local', 'notifications.clearAll');
    await inWindow('local', 'remote-wsl.connect');
    await errorToasts('local');
    const before = await effectsOf('local');
    await answerToast('local', NOT_DETECTED, 'Documentation');
    await waitFor(
      'the page in the recording browser',
      () => openedUrls().length > 0,
      30_000,
    );
    const after = await effectsOf('local');
    deepStrictEqual(
      {
        opened: openedUrls(),
        windows: after.windows,
        settings: after.settings,
        picker: after.picker,
        dialog: after.dialog,
        errors: (await toastDetails('local')).filter(
          each => each.message === NOT_DETECTED,
        ).length,
      },
      {
        opened: [INSTALL_PAGE],
        windows: before.windows,
        settings: before.settings,
        picker: false,
        dialog: false,
        errors: 0,
      },
    );
  });
});
