/**
 * @fileoverview "Open Container Configuration File" in a window on an SSH host (F-0812, card #4295 part 5): the file of
 * the host's folder opens as in a local window, a folder with none goes straight to the wizard's template pick, and the
 * remote indicator lists the entry in its group but does not focus it.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  startInWindow,
  waitFor,
} from '../windows/harness.ts';
import {
  clickStatusItem,
  detailedQuickPickRows,
  editorTabNames,
  pressEscape,
  quickPickFacts,
  quickPickGroups,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.openDevContainerFile';
const TITLE = 'Open Container Configuration File';

/** The placeholder of the step that picks the template of a configuration. */
const TEMPLATE_PLACEHOLDER =
  'Select a container configuration template or enter a custom template id';

/** Makes the folder `name` of the host's home with the configuration `text`, or none, and gives its path on the host. */
async function hostFolder(name: string, text?: string): Promise<string> {
  const folder = `/home/harness/${name}`;
  await onHost('rm', '-rf', folder);
  await onHost('mkdir', '-p', folder);
  if (text !== undefined) {
    await onHost('mkdir', '-p', `${folder}/.devcontainer`);
    await onHost(
      'sh',
      '-c',
      `printf '%s' '${text}' > ${folder}/.devcontainer/devcontainer.json`,
    );
  }
  return folder;
}

/** Opens the host's folder `name` in a window and waits until the window reads its folder, as a command sent earlier finds none. */
async function windowOnHost(name: string): Promise<void> {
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

describe('Open Container Configuration File in a window on an SSH host (card #4295 part 5, F-0812)', function () {
  this.timeout(600_000);

  it('F-0812 AC-14 (c4295-ssh-one): in a window on an SSH host with a folder holding exactly one configuration the command opens that file as a preview tab, with no picker', async () => {
    await hostFolder('c4295-ssh-one', '{"image": "x"}');
    await windowOnHost('c4295-ssh-one');
    try {
      await startInWindow('c4295-ssh-one', COMMAND);
      await waitFor(
        'the configuration to open as a preview tab',
        async () =>
          (await editorTabNames('c4295-ssh-one'))
            .flat()
            .includes('devcontainer.json, preview'),
        60_000,
      );
      deepStrictEqual(await quickPickFacts('c4295-ssh-one'), undefined);
    } finally {
      await closeWindow('c4295-ssh-one').catch(() => undefined);
    }
  });

  it('F-0812 AC-15 (c4295-ssh-none): in a window on an SSH host with no configuration anywhere the command lands on the wizard’s template pick, with no choice of where first', async () => {
    await hostFolder('c4295-ssh-none');
    await windowOnHost('c4295-ssh-none');
    try {
      await startInWindow('c4295-ssh-none', COMMAND);
      await waitFor(
        'the wizard’s first pick',
        async () => (await quickPickFacts('c4295-ssh-none')) !== undefined,
        60_000,
      );
      const facts = await quickPickFacts('c4295-ssh-none');
      await pressEscape('c4295-ssh-none');
      deepStrictEqual(facts?.placeholder, TEMPLATE_PLACEHOLDER);
    } finally {
      await closeWindow('c4295-ssh-none').catch(() => undefined);
    }
  });

  it('F-0812 AC-16 (c4295-ssh-menu): the remote indicator’s menu of a window on an SSH host lists Open Container Configuration File first in its Dev Containers group, and the focused row is another one', async () => {
    await hostFolder('c4295-ssh-menu');
    await windowOnHost('c4295-ssh-menu');
    try {
      await clickStatusItem('c4295-ssh-menu', 'status.host');
      await waitForQuickPick('c4295-ssh-menu', 30_000);
      const rows = await detailedQuickPickRows('c4295-ssh-menu');
      const groups = await quickPickGroups('c4295-ssh-menu');
      await pressEscape('c4295-ssh-menu');
      const index = rows.findIndex(entry => entry.label === TITLE);
      deepStrictEqual(
        {
          heading: groups[index]?.[1],
          focused: rows.find(entry => entry.focused)?.label,
          entryFocused: rows[index]?.focused,
        },
        {
          heading: 'Dev Containers',
          focused: 'Connect to Host...',
          entryFocused: false,
        },
      );
    } finally {
      await closeWindow('c4295-ssh-menu').catch(() => undefined);
    }
  });
});
