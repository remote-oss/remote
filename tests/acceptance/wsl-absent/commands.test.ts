import {deepStrictEqual} from 'node:assert';
import {closeWindow, inWindow, isTrusted} from '../windows/harness.ts';
import {runFromPalette} from '../windows/palette.ts';
import {notificationCentre} from '../windows/renderer.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {runFolder} from '../wsl/wsl-support.ts';
import {
  ERROR,
  NOT_DETECTED,
  QUIET,
  guardAbsent,
  observe,
} from './absent-support.ts';

/** The window of the empty local editor: no folder, and trusted. */
const EMPTY = 'local';

/** The commands F-6202 names that open a WSL window and need no folder, by id, with the title the palette gives them. */
const NAMED_BY_F6202 = [
  ['remote-wsl.connect', 'Connect to WSL'],
  ['remote-wsl.connectInNewWindow', 'Connect to WSL in New Window'],
  ['remote-wsl.connectUsingDistro', 'Connect to WSL using Distro...'],
  [
    'remote-wsl.connectUsingDistroInNewWindow',
    'Connect to WSL using Distro in New Window...',
  ],
] as const;

describe('the WSL commands on a machine with no WSL (card #4290, F-6101)', function () {
  this.timeout(300_000);
  let folderWindow = '';

  before(async () => {
    guardAbsent();
    folderWindow = await openFolderWindow(runFolder('absent-restricted'));
  });

  after(async () => {
    await closeWindow(folderWindow).catch(() => undefined);
  });

  beforeEach(guardAbsent);

  for (const [command, title] of NAMED_BY_F6202) {
    it(`F-6101 AC-10, F-6202 AC-18 (wsl-absent-commands): ${title} shows the error from WSL with Install Now primary and Documentation after it, and no picker or dialog comes first, no window opens, none reloads, no setting changes`, async () => {
      deepStrictEqual(await observe(EMPTY, () => inWindow(EMPTY, command)), {
        ...QUIET,
        errors: ERROR,
        centre: [NOT_DETECTED],
      });
    });
  }

  it('F-6101 AC-10 (wsl-absent-open-folder): Open Folder in WSL shows the error from WSL with Install Now primary and Documentation after it, and no picker or dialog comes first, no window opens, none reloads, no setting changes', async () => {
    deepStrictEqual(
      await observe(EMPTY, () => inWindow(EMPTY, 'remote-wsl.openFolder')),
      {...QUIET, errors: ERROR, centre: [NOT_DETECTED]},
    );
  });

  it('F-6101 AC-10 (wsl-absent-reopen): Reopen Folder in WSL, which needs a folder, shows the error from WSL with Install Now primary and Documentation after it, and no picker or dialog comes first, no window opens, none reloads, no setting changes', async () => {
    deepStrictEqual(
      await observe(folderWindow, () =>
        inWindow(folderWindow, 'remote-wsl.reopenInWSL'),
      ),
      {...QUIET, errors: ERROR, centre: [NOT_DETECTED]},
    );
  });

  it('F-6101 AC-14 (wsl-absent-restricted): in a folder that is not trusted a connect command shows the same error, with no trust prompt and no picker', async () => {
    const observed = await observe(folderWindow, () =>
      inWindow(folderWindow, 'remote-wsl.connect'),
    );
    deepStrictEqual(
      {observed, trusted: await isTrusted(folderWindow)},
      {
        observed: {...QUIET, errors: ERROR, centre: [NOT_DETECTED]},
        trusted: false,
      },
    );
  });

  it('F-6101 AC-19 (wsl-absent-single): "Connect to WSL" and then "Connect to WSL using Distro..." from the palette, with no dismiss between, leave one notification in the centre', async () => {
    await inWindow(EMPTY, 'notifications.clearAll');
    await runFromPalette(EMPTY, 'WSL: Connect to WSL');
    await runFromPalette(EMPTY, 'WSL: Connect to WSL using Distro...');
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(await notificationCentre(EMPTY), [NOT_DETECTED]);
  });

  it('F-6101 AC-16 (wsl-absent-no-failed-part): with WSL absent no notification says "Failed to run" after any command of the list', async () => {
    const shown: string[] = [];
    for (const [command] of NAMED_BY_F6202) {
      shown.push(
        ...(await observe(EMPTY, () => inWindow(EMPTY, command))).centre,
      );
    }
    shown.push(
      ...(await observe(EMPTY, () => inWindow(EMPTY, 'remote-wsl.openFolder')))
        .centre,
      ...(
        await observe(folderWindow, () =>
          inWindow(folderWindow, 'remote-wsl.reopenInWSL'),
        )
      ).centre,
    );
    deepStrictEqual(
      shown.filter(text => text.includes('Failed to run')),
      [],
    );
  });
});
