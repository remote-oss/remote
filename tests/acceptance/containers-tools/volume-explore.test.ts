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
  runScopedName,
  waitFor,
} from '../windows/harness.ts';
import {EXPLORE, VOLUMES_VIEW} from '../windows/tools-views.ts';
import {
  rememberPage,
  rowMenuAction,
  statusBarText,
  toastFacts,
  type ToastFacts,
  viewRows,
} from '../windows/renderer.ts';

/** The explore window is named after the folder `/volume`. */
const WINDOW = 'volume';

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
      await waitFor(
        `the Volumes view to list ${volume}`,
        async () => {
          await inWindow('local', `${VOLUMES_VIEW.id}.focus`);
          return ((await viewRows('local', VOLUMES_VIEW.title)) ?? []).some(
            shown => shown.label.includes(volume),
          );
        },
        120_000,
      );
      await inWindow('local', 'notifications.clearAll');
      const before = openWindowNames().length;
      await rowMenuAction('local', VOLUMES_VIEW.title, volume, EXPLORE);
      const notices: ToastFacts[] = [];
      const sampling = {active: true};
      const sampler = (async () => {
        while (sampling.active) {
          for (const window of ['local', WINDOW]) {
            notices.push(...(await toastFacts(window).catch(() => [])));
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
              notices.map(
                shown =>
                  `${shown.message} | ${shown.links.map(each => each.text).join(',')} | ${shown.buttons.map(each => each.label).join(',')}`,
              ),
            ),
          ],
        ],
        ['Inspect Volume', true, ['Connecting to Dev Container | show log | ']],
      );
    } finally {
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
  });
});
