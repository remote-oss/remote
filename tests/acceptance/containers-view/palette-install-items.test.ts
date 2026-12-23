/**
 * @fileoverview The Dev Containers items of the Command Palette in a local window with a folder open, per platform
 * (F-0207 AC-7, AC-8): Windows lists the items of `WINDOWS_ITEMS`, with "Install Docker in WSL" right after "Install
 * Docker"; macOS and Linux list the same set without that item, so Linux's install items are the devcontainer CLI and
 * Docker alone. Listing the palette runs none of them. The counts of the spec's palette (32 and 31) wait for the
 * commands the manifest lacks, which a later row reads.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {closeWindow, terminalNames, variable} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {notifications} from '../windows/renderer.ts';

/** The item that only a Windows client lists, and the one it follows. */
const INSTALL_IN_WSL = 'Dev Containers: Install Docker in WSL';
const INSTALL_DOCKER = 'Dev Containers: Install Docker';

/** The Dev Containers items of a Windows window with a folder open, as the palette's alphabetical list has them. */
const WINDOWS_ITEMS: string[] = [
  'Dev Containers: Add Dev Container Configuration Files...',
  'Dev Containers: Attach to Running Container...',
  'Dev Containers: Attach to Running Kubernetes Container...',
  'Dev Containers: Clean Up Dev Containers...',
  'Dev Containers: Clean Up Dev Volumes...',
  'Dev Containers: Clone GitHub Pull Request in Container Volume...',
  'Dev Containers: Clone Repository in Container Volume...',
  'Dev Containers: Clone Repository in Named Container Volume...',
  'Dev Containers: Configure Container Features...',
  'Dev Containers: Explore a Volume in a Dev Container...',
  'Dev Containers: Get Started with Dev Containers',
  'Dev Containers: Help',
  'Dev Containers: Install devcontainer CLI',
  'Dev Containers: Install Docker',
  'Dev Containers: Install Docker in WSL',
  'Dev Containers: New Dev Container...',
  'Dev Containers: Open Attached Container Configuration File...',
  'Dev Containers: Open Container Configuration File',
  'Dev Containers: Open Folder in Container...',
  'Dev Containers: Open Workspace in Container...',
  'Dev Containers: Rebuild and Reopen in Container',
  'Dev Containers: Rebuild Without Cache and Reopen in Container',
  'Dev Containers: Reopen in Container',
  'Dev Containers: Report Issue...',
  "Dev Containers: Reset Don't Show Recovery Container Notification",
  "Dev Containers: Reset Don't Show Reopen Notification",
  'Dev Containers: Settings',
  'Dev Containers: Show Container Log',
  'Dev Containers: Show Previous Log',
  'Dev Containers: Try a Dev Container Sample...',
];

/** The items in the order of the palette's list, which the sort of `localeCompare` reproduces. */
function sorted(items: readonly string[]): string[] {
  return [...items].sort((first, second) => first.localeCompare(second));
}

/** What each platform's items are read as and expected to read as: Windows by the set and the item after Install Docker, the others by the set and the missing WSL item. */
function readAndExpected(items: string[]): {read: unknown; expected: unknown} {
  if (process.platform === 'win32') {
    return {
      read: [sorted(items), items[items.indexOf(INSTALL_DOCKER) + 1]],
      expected: [sorted(WINDOWS_ITEMS), INSTALL_IN_WSL],
    };
  }
  return {
    read: [items.includes(INSTALL_IN_WSL), sorted(items)],
    expected: [
      false,
      sorted(WINDOWS_ITEMS.filter(label => label !== INSTALL_IN_WSL)),
    ],
  };
}

describe('The Dev Containers items of the palette in a local window (card #5297)', function () {
  this.timeout(300_000);

  it('F-0207 AC-7, AC-8 (c5297-palette): a Windows window with a folder lists Install Docker in WSL right after Install Docker, a macOS or Linux window lists the same set without it, and none of them has run', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c5297-palette');
    mkdirSync(folder, {recursive: true});
    const name = await openFolderWindow(folder);
    try {
      const items = (await paletteItems(name, 'Dev Containers: ')).filter(
        label => label.startsWith('Dev Containers: '),
      );
      const {read, expected} = readAndExpected(items);
      deepStrictEqual(
        {
          items: read,
          terminal: (await terminalNames(name)).includes('Dev Containers'),
          notices: await notifications(name),
        },
        {items: expected, terminal: false, notices: []},
        `the Dev Containers items: ${JSON.stringify(items)}`,
      );
    } finally {
      await closeWindow(name);
    }
  });
});
