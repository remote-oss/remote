/**
 * @fileoverview The Dev Containers commands a window on an SSH host offers (card #3246, F-1302 AC-6 and AC-9): the
 * Command Palette lists the commands that start a dev container and not the reopen commands of other remotes, and the
 * remote indicator's menu lists its Dev Containers entries in the order of the criteria.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  waitFor,
} from '../windows/harness.ts';
import {
  allQuickPickRows,
  clickStatusItem,
  paletteRows,
  pressEscape,
  quickPickFacts,
} from '../windows/renderer.ts';

/** The commands F-1302 AC-6 lists that this package has, by the title the palette shows. */
const OFFERED = [
  'Reopen in Container',
  'Rebuild and Reopen in Container',
  'Rebuild Without Cache and Reopen in Container',
  'Add Dev Container Configuration Files...',
  'Configure Container Features...',
];

/** The reopen commands of the other remotes, which a window on an SSH host is not offered. */
const NOT_OFFERED = [
  'Reopen Folder Locally',
  'Reopen Folder in SSH',
  'Reopen Folder in Tunnel',
];

/** The entries of the remote indicator's menu that this package has, in the order F-1302 AC-9 gives them. */
const INDICATOR_ORDER = [
  'Attach to Running Container...',
  'Add Dev Container Configuration Files...',
  'Reopen in Container',
];

/** Makes the folder `name` of the host's home with a configuration, and opens a window on it. */
async function openOnHost(name: string): Promise<void> {
  const folder = `/home/harness/${name}`;
  await onHost('rm', '-rf', folder);
  await onHost('mkdir', '-p', `${folder}/.devcontainer`);
  await onHost(
    'sh',
    '-c',
    `printf '%s' '{"image": "x"}' > ${folder}/.devcontainer/devcontainer.json`,
  );
  await openWindow('harness', name);
  await waitFor(
    'the window to read its folder',
    () =>
      inWindow(name, 'acceptance.agent.statFolder').then(
        () => true,
        () => false,
      ),
    60_000,
  );
}

/** Whether the palette of window `name` lists a command with the title `title`. */
async function paletteOffers(name: string, title: string): Promise<boolean> {
  return (await paletteRows(name, `Dev Containers: ${title}`)).some(label =>
    label.endsWith(title),
  );
}

describe('the Dev Containers commands of a window on an SSH host (card #3246)', function () {
  this.timeout(600_000);

  it('F-1302 AC-6 (c3246-palette): the Command Palette of a window on an SSH host offers the commands that start a dev container that this package has, and none of the reopen commands of the other remotes', async () => {
    await openOnHost('c3246-palette');
    try {
      const offered: boolean[] = [];
      for (const title of OFFERED) {
        offered.push(await paletteOffers('c3246-palette', title));
      }
      const refused: boolean[] = [];
      for (const title of NOT_OFFERED) {
        refused.push(await paletteOffers('c3246-palette', title));
      }
      deepStrictEqual(
        [offered, refused],
        [OFFERED.map(() => true), NOT_OFFERED.map(() => false)],
      );
    } finally {
      await closeWindow('c3246-palette').catch(() => undefined);
    }
  });

  it('F-1302 AC-9 (c3246-indicator): the remote indicator’s menu of a window on an SSH host with a folder open lists Attach to Running Container, Add Dev Container Configuration Files and Reopen in Container, in that order', async () => {
    await openOnHost('c3246-indicator');
    try {
      await clickStatusItem('c3246-indicator', 'status.host');
      await waitFor(
        'the remote indicator’s menu',
        async () => (await quickPickFacts('c3246-indicator')) !== undefined,
        30_000,
      );
      const labels = (await allQuickPickRows('c3246-indicator')).map(
        entry => entry.label,
      );
      await pressEscape('c3246-indicator');
      const positions = INDICATOR_ORDER.map(title =>
        labels.findIndex(label => label.includes(title)),
      );
      deepStrictEqual(
        {
          missing: positions.includes(-1),
          ordered: positions.every(
            (position, index) =>
              index === 0 || position > (positions[index - 1] ?? 0),
          ),
        },
        {missing: false, ordered: true},
        `the menu listed ${JSON.stringify(labels)}`,
      );
    } finally {
      await closeWindow('c3246-indicator').catch(() => undefined);
    }
  });
});
