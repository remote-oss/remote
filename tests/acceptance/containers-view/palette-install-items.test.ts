/**
 * @fileoverview The Dev Containers items of the Command Palette in a local window, per platform (F-0207 AC-7, AC-8): on
 * Windows 32 items with "Install Docker in WSL" between "Install Docker" and "New Dev Container...", on macOS the same
 * set without it, and on Linux no such item and only "Install devcontainer CLI" and "Install Docker" among the install
 * items. Listing the palette runs none of them.
 */

import {deepStrictEqual} from 'node:assert';
import {terminalNames} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {notifications} from '../windows/renderer.ts';

/** The item that only a Windows client lists. */
const INSTALL_IN_WSL = 'Dev Containers: Install Docker in WSL';

/** What each platform's items are read as and expected to read as: Windows by count and position, macOS by count and the missing item, Linux by its install items. */
function readAndExpected(items: string[]): {read: unknown; expected: unknown} {
  if (process.platform === 'win32') {
    return {
      read: [items.length, items[15], items[16], items[17]],
      expected: [
        32,
        'Dev Containers: Install Docker',
        INSTALL_IN_WSL,
        'Dev Containers: New Dev Container...',
      ],
    };
  }
  if (process.platform === 'darwin') {
    return {
      read: [items.includes(INSTALL_IN_WSL), items.length],
      expected: [false, 31],
    };
  }
  return {
    read: [
      items.includes(INSTALL_IN_WSL),
      items
        .filter(label => label.startsWith('Dev Containers: Install '))
        .sort((first, second) => first.localeCompare(second)),
    ],
    expected: [
      false,
      [
        'Dev Containers: Install devcontainer CLI',
        'Dev Containers: Install Docker',
      ],
    ],
  };
}

describe('The Dev Containers items of the palette in a local window (card #5297)', function () {
  this.timeout(300_000);

  it('F-0207 AC-7, AC-8 (c5297-palette): a Windows window lists 32 items with Install Docker in WSL at the 17th, a macOS window the same set without it, and a Linux window only the two other install items, and none of them has run', async () => {
    const items = (await paletteItems('local', 'Dev Containers: ')).filter(
      label => label.startsWith('Dev Containers: '),
    );
    const {read, expected} = readAndExpected(items);
    deepStrictEqual(
      {
        items: read,
        terminal: (await terminalNames('local')).includes('Dev Containers'),
        notices: await notifications('local'),
      },
      {items: expected, terminal: false, notices: []},
      `the Dev Containers items: ${JSON.stringify(items)}`,
    );
  });
});
