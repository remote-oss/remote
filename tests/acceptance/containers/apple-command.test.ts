import {deepStrictEqual} from 'node:assert';
import {setUserSetting} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  containersLog,
  containersLogSince,
  startInWindow,
} from '../windows/harness.ts';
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

  it('F-0605 AC-1 (c3033-palette): the command is in the Command Palette while its experimental setting is on, and not while it is off', async () => {
    const shownOff = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    await setUserSetting(SETTING, true);
    const shownOn = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    deepStrictEqual([shownOff, shownOn], [[], [`Dev Containers: ${TITLE}...`]]);
  });

  it('F-0605 AC-6 (c3033-cancel): the attach warning comes first, and Cancel on it ends the command with no dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    const shown = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        shown.message,
        shown.buttons,
        await dialogOf('local'),
        await quickPickOf('local'),
      ],
      [
        'Attaching to a container may execute arbitrary code.',
        coreButtons(['Learn More', 'Cancel', 'Got It']),
        undefined,
        undefined,
      ],
    );
  });

  it('F-0605 AC-6 (c3033-learn-more): Learn More on the attach warning asks to open the external website, and Cancel there ends the command with no dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    await waitForDialog('local', 60_000);
    await answerDialog('local', 'Learn More');
    const website = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        website.message.startsWith('Do you want'),
        await dialogOf('local'),
        await quickPickOf('local'),
      ],
      [true, undefined, undefined],
    );
  });

  it('F-0605 AC-7 (c3033-not-macos): after Got It on the attach warning, a client that is not macOS gets the one OK dialog, no picker and nothing written to the log', async function () {
    // A macOS client has no such dialog: it looks for the container program and shows S037 when it finds none.
    if (process.platform === 'darwin') {
      this.skip();
    }
    await setUserSetting(SETTING, true);
    const logged = containersLog().length;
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
      [outcome, await dialogOf('local'), containersLogSince(logged)],
      [
        [
          '',
          'Apple Containerization is only available on macOS.',
          ['OK'],
          undefined,
        ],
        undefined,
        [],
      ],
    );
  });
});
