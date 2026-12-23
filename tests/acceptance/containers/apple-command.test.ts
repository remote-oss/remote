import {deepStrictEqual} from 'node:assert';
import {setUserSetting} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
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

  it('F-0101 AC-17 (c-5775-palette-family): with the setting at its default, the Command Palette filtered by "Dev Containers" lists the family and not Attach to Running Apple Container', async () => {
    const rows = await paletteRows('local', 'Dev Containers');
    deepStrictEqual(
      {
        apple: rows.filter(entry => entry.includes(TITLE)),
        some: rows.some(entry => entry.startsWith('Dev Containers:')),
      },
      {apple: [], some: true},
    );
  });

  it('F-0605 AC-6, F-0101 AC-17 (c3033-cancel): the attach warning comes first, and Cancel on it ends the command with no dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    const shown = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        shown.message,
        shown.details,
        shown.buttons,
        await dialogOf('local'),
        await quickPickOf('local'),
      ],
      [
        'Attaching to a container may execute arbitrary code.',
        'Only attach to a container if you trust its origin.',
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
});
