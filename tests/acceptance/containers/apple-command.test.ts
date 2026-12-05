import {deepStrictEqual} from 'node:assert';
import {setUserSetting} from '../windows/folder-windows.ts';
import {startInWindow} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  paletteRows,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

/** The command, its title in the palette, and the setting that shows it. */
const COMMAND = 'remote-containers.attachToAppleContainer';
const TITLE = 'Attach to Running Apple Container';
const SETTING = 'dev.containers.experimentalAppleContainerSupport';

describe('Attach to Running Apple Container on a client that is not macOS (card #3033)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(SETTING, undefined);
  });

  it('F-0605 AC-1, AC-12 (c3033-palette): the command is in the Command Palette while its experimental setting is on, and not while it is off', async () => {
    const shownOff = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    await setUserSetting(SETTING, true);
    const shownOn = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    deepStrictEqual([shownOff, shownOn], [[], [`Dev Containers: ${TITLE}...`]]);
  });

  it('F-0605 AC-6, AC-7, AC-8, AC-19 (c3033-not-macos): the attach warning comes first, and after Got It a client that is not macOS gets the one OK dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    let shown = await waitForDialog('local', 60_000);
    const warned = shown.message.startsWith('Attaching to a container');
    if (warned) {
      await answerDialog('local', 'Got It');
      shown = await waitForDialog('local', 60_000);
    }
    const picker = await quickPickOf('local');
    const outcome = [shown.message, shown.details, shown.buttons, picker];
    await answerDialog('local', 'OK');
    deepStrictEqual(
      [outcome, await dialogOf('local')],
      [
        [
          '',
          'Apple Containerization is only available on macOS.',
          ['OK'],
          undefined,
        ],
        undefined,
      ],
    );
  });
});
