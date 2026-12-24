/**
 * @fileoverview F-0603's Explore in a Dev Container on a volume row of Container Tools (#3826): the current window, not a
 * new one, becomes the explore window. It runs after the other rows of the launch, since it takes the `local` window away.
 * Rows are prefixed `c3826-`.
 */

import {deepStrictEqual} from 'node:assert';
import {docker} from '../windows/attach-support.ts';
import {
  closeWindow,
  connectedToContainer,
  inWindow,
  isOpen,
  openWindowNames,
  relaunchEditor,
  runScopedName,
  waitFor,
} from '../windows/harness.ts';
import {EXPLORE, VOLUMES_VIEW} from '../windows/tools-views.ts';
import {
  rememberPage,
  rowMenuAction,
  statusBarText,
  toastsOfPages,
  viewRows,
} from '../windows/renderer.ts';
import {
  fillVolume,
  surfaceTexts,
  VOLUME_CONTENTS,
} from '../windows/volume-contents.ts';

/** The explore window is named after the folder `/volume`. */
const WINDOW = 'volume';

/** Waits until the Volumes view of window `name` lists `volume`. */
async function listed(volume: string, name: string): Promise<void> {
  await waitFor(
    `the Volumes view to list ${volume}`,
    async () => {
      await inWindow(name, `${VOLUMES_VIEW.id}.focus`);
      return ((await viewRows(name, VOLUMES_VIEW.title)) ?? []).some(shown =>
        shown.label.includes(volume),
      );
    },
    120_000,
  );
}

/** Removes the explore containers of `volume`, then the volume. */
async function removed(volume: string): Promise<void> {
  const explorers = await docker(
    'ps',
    '-aq',
    '--filter',
    `label=vsch.local.volume=${volume}`,
  );
  if (explorers !== '') {
    await docker('rm', '-f', ...explorers.split('\n'));
  }
  await docker('volume', 'rm', '-f', volume);
}

describe('F-0603 Explore in a Dev Container from a volume row (#3826)', function () {
  this.timeout(1_800_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await closeWindow(WINDOW).catch(() => undefined);
  });

  it('F-0603 AC-5 (c3826-explore): Explore in a Dev Container on a volume row turns the current window into the explore window of that volume, and opens no other window', async () => {
    const volume = runScopedName('c3826-explore');
    await docker('volume', 'create', volume);
    try {
      await listed(volume, 'local');
      await inWindow('local', 'notifications.clearAll');
      const before = openWindowNames().length;
      await rowMenuAction('local', VOLUMES_VIEW.title, volume, EXPLORE);
      const notices = new Set<string>();
      const sampling = {active: true};
      const sampler = (async () => {
        while (sampling.active) {
          for (const toast of await toastsOfPages().catch(() => [])) {
            notices.add(toast);
          }
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      })();
      try {
        await waitFor(
          'the explore window to open',
          () => Promise.resolve(isOpen(WINDOW)),
          300_000,
        );
        await connectedToContainer(WINDOW, 900_000);
      } finally {
        sampling.active = false;
        await sampler;
      }
      await waitFor(
        'the remote indicator to settle',
        async () =>
          !(await statusBarText(WINDOW, 'status.host')).includes(
            'Opening Remote',
          ),
        60_000,
      );
      deepStrictEqual(
        [
          await statusBarText(WINDOW, 'status.host'),
          openWindowNames().length <= before,
          [
            ...new Set(
              [...notices]
                .filter(toast =>
                  toast.startsWith('Connecting to Dev Container'),
                )
                .map(toast => toast.split(': ')[0]),
            ),
          ],
        ],
        ['Inspect Volume', true, ['Connecting to Dev Container (show log)']],
      );
    } finally {
      await removed(volume);
    }
  });

  it('F-0504 AC-16 (c5826-explore-row): Explore in Dev Container on a Dev Volumes row, for each of the five contents, shows no text with "Inspect Dev Container"', async () => {
    const shown: Array<[string, string[]]> = [];
    for (const [kind, script] of VOLUME_CONTENTS) {
      const local = await relaunchEditor(
        {},
        'a local window with the Volumes view, since an explore window takes the one before away',
      );
      const volume = runScopedName(`c-5826-${kind}`);
      await docker('volume', 'create', volume);
      try {
        await fillVolume(volume, script);
        await listed(volume, local);
        await rowMenuAction(local, VOLUMES_VIEW.title, volume, EXPLORE);
        await waitFor(
          'the explore window to open',
          () => Promise.resolve(isOpen(WINDOW)),
          300_000,
        );
        await connectedToContainer(WINDOW, 900_000);
        shown.push([
          kind,
          (await surfaceTexts(WINDOW)).filter(text =>
            text.includes('Inspect Dev Container'),
          ),
        ]);
        await closeWindow(WINDOW);
      } finally {
        await removed(volume);
      }
    }
    deepStrictEqual(
      shown,
      VOLUME_CONTENTS.map(([kind]) => [kind, []]),
    );
  });
});
