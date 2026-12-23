import {deepStrictEqual} from 'node:assert';
import {
  isTrusted,
  nextEmptyWindow,
  openWindowNames,
  startInWindow,
} from '../windows/harness.ts';
import {chooseQuickPickRow, dialogOf} from '../windows/renderer.ts';
import {
  CONNECT_MILLISECONDS,
  folderWindow,
  PALETTE_TITLES,
  pickerRows,
  seenDuring,
} from './picker-support.ts';
import {wslPaletteEntries} from './wsl-support.ts';
import {closedQuietly, connectedEmpty, distros} from './wsl-windows-support.ts';

/**
 * Whether any window open now shows a dialog. Only open windows are read: a closed or reloaded window's name stays
 * registered, and a read of its page waits out the page bound.
 */
async function anyDialog(): Promise<boolean> {
  for (const name of openWindowNames()) {
    if ((await dialogOf(name).catch(() => undefined)) !== undefined) {
      return true;
    }
  }
  return false;
}

describe('the connect commands in Restricted Mode (card #5656)', function () {
  this.timeout(900_000);

  it('F-6202 AC-1 (pick-palette-restricted): in a folder window in Restricted Mode the palette lists the four connect commands for "WSL: Connect"', async () => {
    const from = await folderWindow('pick-palette-restricted');
    try {
      const listed = await wslPaletteEntries(from);
      deepStrictEqual(
        [
          await isTrusted(from),
          PALETTE_TITLES.filter(title => listed.includes(title)),
        ],
        [false, PALETTE_TITLES],
      );
    } finally {
      await closedQuietly(from);
    }
  });

  it('F-6202 AC-15 (pick-restricted-connect): from a window in Restricted Mode each of the four commands opens its WSL window with no trust prompt or other dialog first', async () => {
    const {installed} = distros();
    const results: Array<[string, boolean | undefined, boolean, boolean]> = [];
    for (const [command, picks] of [
      ['remote-wsl.connect', false],
      ['remote-wsl.connectInNewWindow', false],
      ['remote-wsl.connectUsingDistro', true],
      ['remote-wsl.connectUsingDistroInNewWindow', true],
    ] as const) {
      const from = await folderWindow(`pick-restricted-${command.slice(11)}`);
      const trusted = await isTrusted(from);
      let opened = '';
      try {
        const dialog = await seenDuring(anyDialog, async () => {
          opened = await nextEmptyWindow(async () => {
            await startInWindow(from, command);
            if (picks) {
              await pickerRows(from);
              await chooseQuickPickRow(from, installed);
            }
          });
          await connectedEmpty(opened, installed, CONNECT_MILLISECONDS);
        });
        results.push([command, trusted, dialog, opened !== '']);
      } finally {
        await closedQuietly(opened);
        await closedQuietly(from);
      }
    }
    deepStrictEqual(results, [
      ['remote-wsl.connect', false, false, true],
      ['remote-wsl.connectInNewWindow', false, false, true],
      ['remote-wsl.connectUsingDistro', false, false, true],
      ['remote-wsl.connectUsingDistroInNewWindow', false, false, true],
    ]);
  });
});
