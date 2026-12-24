import {deepStrictEqual, strictEqual} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {runCommand} from '../../../tools/command-runner.ts';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {closeWindow, inWindow} from '../windows/harness.ts';
import {notificationCentre, toastFacts} from '../windows/renderer.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {pickerSeenDuring} from '../wsl/picker-support.ts';
import {runFolder} from '../wsl/wsl-support.ts';
import {NOT_DETECTED, NOT_INSTALLED} from '../wsl-absent/absent-support.ts';

/** The six commands of F-6101 3.1, by id; the last two need a folder in the window. */
const COMMANDS = [
  'remote-wsl.connect',
  'remote-wsl.connectInNewWindow',
  'remote-wsl.connectUsingDistro',
  'remote-wsl.connectUsingDistroInNewWindow',
  'remote-wsl.openFolder',
  'remote-wsl.reopenInWSL',
] as const;

/** The notice of a connect that finds WSL with no distro. */
const NO_DISTRO =
  'No WSL distros found. New distros can be installed from the Microsoft Store.';

/** How long a run waits for a late notification before it reads. */
const SETTLE_MILLISECONDS = 3000;

/**
 * Fails unless WSL is installed and has no distro: `wsl.exe --status` must not say the feature is missing and must end
 * 0, and `wsl.exe -l -v` must end non-zero saying there are no installed distributions.
 */
function guardNoDistro(): void {
  const status = runCommand('wsl.exe', ['--status']);
  const listing = runCommand('wsl.exe', ['-l', '-v']);
  const statusText = wslText(`${status.stdout}${status.stderr}`);
  const listingText = wslText(`${listing.stdout}${listing.stderr}`);
  strictEqual(
    status.status === 0 &&
      !statusText.includes(NOT_INSTALLED) &&
      listing.status !== 0 &&
      listingText.includes('has no installed distributions'),
    true,
    `this machine is not WSL with no distro: --status ended ${String(status.status)} with ${JSON.stringify(statusText)}, -l -v ended ${String(listing.status)} with ${JSON.stringify(listingText)}`,
  );
}

describe('the WSL commands on a machine with WSL and no distro (card #4464, F-6101)', function () {
  this.timeout(300_000);
  let folderWindow = '';

  before(async () => {
    guardNoDistro();
    folderWindow = await openFolderWindow(runFolder('nodistro-folder'));
  });

  after(async () => {
    await closeWindow(folderWindow).catch(() => undefined);
  });

  beforeEach(guardNoDistro);

  /** Runs `command` in the window that suits it with the notifications cleared, and gives what the window shows after a wait. */
  async function shownAfter(
    command: string,
  ): Promise<{toasts: string[]; centre: string[]}> {
    const window = command.endsWith('reopenInWSL') ? folderWindow : 'local';
    await inWindow(window, 'notifications.clearAll');
    await inWindow(window, command);
    await delay(SETTLE_MILLISECONDS);
    return {
      toasts: (await toastFacts(window)).map(each => each.message),
      centre: await notificationCentre(window),
    };
  }

  for (const [command, title] of [
    ['remote-wsl.connect', 'Connect to WSL'],
    ['remote-wsl.connectUsingDistro', 'Connect to WSL using Distro...'],
  ] as const) {
    it(`F-6101 AC-15 (wsl-nodistro-no-error): "${title}" shows no not-detected error`, async () => {
      const read = await shownAfter(command);
      deepStrictEqual(
        [...read.toasts, ...read.centre].filter(text => text === NOT_DETECTED),
        [],
      );
    });
  }

  it('F-6202 AC-19 (pick-nodistro): "Connect to WSL using Distro..." shows no picker and the "No WSL distros found..." notification, with no button', async () => {
    await inWindow('local', 'notifications.clearAll');
    const picker = await pickerSeenDuring('local', async () => {
      await inWindow('local', 'remote-wsl.connectUsingDistro');
      await delay(SETTLE_MILLISECONDS);
    });
    const notices = (await toastFacts('local')).filter(
      each => each.message === NO_DISTRO,
    );
    deepStrictEqual(
      [picker, notices.map(each => [each.severity, each.buttons.length])],
      [false, [['info', 0]]],
    );
  });

  it('F-6101 AC-16 (wsl-nodistro-no-failed): with WSL and no distro no notification says "Failed to run" after any command of the list', async () => {
    const shown: string[] = [];
    for (const command of COMMANDS) {
      const read = await shownAfter(command);
      shown.push(...read.toasts, ...read.centre);
    }
    deepStrictEqual(
      shown.filter(text => text.includes('Failed to run')),
      [],
    );
  });
});
