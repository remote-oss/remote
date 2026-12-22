/**
 * @fileoverview F-0603's row menus in Container Tools' own views (#3826): the two items Dev Containers adds to a
 * running container's row and to a volume's row, and what the attach item does with the one-time warning. Rows are
 * prefixed `c3826-`.
 */

import {deepStrictEqual} from 'node:assert';
import {
  attachedAfter,
  docker,
  listingOnly,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {rowsOfOpenedView} from '../windows/dev-containers-view.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {
  closeWindow,
  containersLog,
  inWindow,
  openWindowNames,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  pressEscape,
  quickPickOf,
  rememberPage,
  rowContextMenu,
  rowMenuAction,
  rowMenuActionAfter,
  viewRows,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** Container Tools' views, by the ids remote-oss/remote-containers#F-0603 names (AC-7) and the titles their panes show. */
const CONTAINERS_VIEW = {
  id: 'vscode-containers.views.containers',
  title: 'Containers',
};
const VOLUMES_VIEW = {
  id: 'vscode-containers.views.volumes',
  title: 'Volumes',
};

/** The items this feature adds. */
const ATTACH = 'Attach Visual Studio Code';
const EXPLORE = 'Explore in a Dev Container';

/** The setting that names the Docker program of Dev Containers. */
const DOCKER_PATH = 'dev.containers.dockerPath';

/** The group the containers of these rows are started in. */
const GROUP = 'c3826';

/** The label of the row of `container` in Container Tools' Containers view, once the view lists it. */
async function containerRowLabel(container: string): Promise<string> {
  let label = '';
  await waitFor(
    `the Containers view to list ${container}`,
    async () => {
      await inWindow('local', `${CONTAINERS_VIEW.id}.focus`);
      const rows = (await viewRows('local', CONTAINERS_VIEW.title)) ?? [];
      label =
        rows.find(shown =>
          `${shown.label} ${shown.description}`.includes(container),
        )?.label ?? '';
      return label !== '';
    },
    120_000,
  );
  return label;
}

/** The label of the row of the volume `volume` in the Volumes view, once the view lists it. */
async function volumeRowLabel(volume: string): Promise<string> {
  await waitFor(
    `the Volumes view to list ${volume}`,
    async () => {
      await inWindow('local', `${VOLUMES_VIEW.id}.focus`);
      const rows = (await viewRows('local', VOLUMES_VIEW.title)) ?? [];
      return rows.some(shown => shown.label.includes(volume));
    },
    120_000,
  );
  return volume;
}

/** The items of `menu` that are Container Tools' neighbours of ours or ours, in the order the menu shows them. */
function around(menu: readonly string[], items: readonly string[]): string[] {
  return menu.filter(item => items.includes(item));
}

describe('F-0603 the row menus of Container Tools (#3826)', function () {
  this.timeout(900_000);

  const windows: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-1, AC-2 (c3826-container-menu): a running container’s row menu has Attach Visual Studio Code between Attach Shell and Inspect, and a stopped container’s row has none', async () => {
    const name = runScopedName('c3826-menu');
    await started(name, GROUP);
    const label = await containerRowLabel(name);
    const running = around(
      await rowContextMenu('local', CONTAINERS_VIEW.title, label),
      ['Attach Shell', ATTACH, 'Inspect'],
    );
    await docker('stop', name);
    await waitFor(
      'the row menu to stop offering the attach',
      async () =>
        !(await rowContextMenu('local', CONTAINERS_VIEW.title, label)).includes(
          ATTACH,
        ),
      60_000,
    );
    deepStrictEqual(running, ['Attach Shell', ATTACH, 'Inspect']);
  });

  it('F-0603 AC-4 (c3826-volume-menu): a volume’s row menu has Explore in a Dev Container between Inspect and Remove...', async () => {
    const volume = runScopedName('c3826-volume');
    await docker('volume', 'create', volume);
    try {
      const label = await volumeRowLabel(volume);
      deepStrictEqual(
        around(await rowContextMenu('local', VOLUMES_VIEW.title, label), [
          'Inspect',
          EXPLORE,
          'Remove...',
        ]),
        ['Inspect', EXPLORE, 'Remove...'],
      );
    } finally {
      await docker('volume', 'rm', '-f', volume);
    }
  });

  it('F-0603 AC-9, AC-3 (c3826-attach): Cancel on the warning leaves everything as it was and the same warning comes back on the next click; Got It opens one new window attached to the container, with no picker, and the first window stays', async () => {
    const name = runScopedName('c3826-attach');
    await started(name, GROUP);
    const label = await containerRowLabel(name);
    const before = openWindowNames();
    await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
    const first = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 3000));
    const afterCancel = [
      await dialogOf('local'),
      await quickPickOf('local'),
      openWindowNames().length === before.length,
    ];
    let again = '';
    await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
    await waitForDialog('local', 60_000);
    await answerDialog('local', 'Learn More');
    await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 3000));
    const afterLearnMore = [
      await dialogOf('local'),
      await quickPickOf('local'),
      openWindowNames().length === before.length,
    ];
    const attached = await attachedAfter(async () => {
      await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
      again = (await waitForDialog('local', 60_000)).message;
      await answerDialog('local', 'Got It');
    }, before);
    windows.push(attached);
    const rows = await rowsOfOpenedView(attached, shown =>
      shown.some(each => each.icon === 'vm-active.svg'),
    );
    deepStrictEqual(
      [
        first.message,
        again,
        first.buttons,
        afterCancel,
        afterLearnMore,
        await quickPickOf('local'),
        openWindowNames().length === before.length + 1,
        rows.filter(each => each.icon === 'vm-active.svg').length,
      ],
      [
        'Attaching to a container may execute arbitrary code.',
        'Attaching to a container may execute arbitrary code.',
        ['Learn More', 'Cancel', 'Got It'],
        [undefined, undefined, true],
        [undefined, undefined, true],
        undefined,
        true,
        1,
      ],
    );
  });

  it('F-0603 AC-23 (c3826-again): attaching again from the same row of the first window opens no dialog or picker and one more window attached to the same container', async () => {
    const name = runScopedName('c3826-again');
    await started(name, GROUP);
    const label = await containerRowLabel(name);
    const first = await attachedAfter(async () => {
      await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
      await waitForDialog('local', 30_000).then(
        () => answerDialog('local', 'Got It'),
        () => undefined,
      );
    });
    windows.push(first);
    const second = await attachedAfter(() =>
      rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH),
    );
    windows.push(second);
    deepStrictEqual(
      [
        await dialogOf('local'),
        await quickPickOf('local'),
        first === second,
        windows.length,
      ],
      [undefined, undefined, false, 2],
    );
  });

  it('F-0603 AC-19 (c3826-gone): a container removed while its row menu stays open, and Container Tools redraws without it, gives the dialog that no container is running when the stale item is clicked (the Docker program of the setting lists none, since the run’s own host container runs besides)', async function () {
    skipUntilEngineFakes(this);
    const name = runScopedName('c3826-gone');
    const others = await docker('ps', '--format', '{{.Names}} {{.Image}}');
    await setUserSetting(DOCKER_PATH, listingOnly('c3826-none', 'nothing'));
    await started(name, GROUP);
    const label = await containerRowLabel(name);
    await rowMenuActionAfter(
      'local',
      CONTAINERS_VIEW.title,
      label,
      ATTACH,
      async () => {
        await docker('rm', '-f', name);
        await waitFor(
          'the Containers view to redraw without the container',
          async () =>
            !((await viewRows('local', CONTAINERS_VIEW.title)) ?? []).some(
              shown => shown.label === label,
            ),
          120_000,
        );
      },
    );
    const shown = await waitForDialog('local', 60_000).catch(
      async (caught: unknown) => {
        throw new Error(
          `${caught instanceof Error ? caught.message : String(caught)}; running before the row ${JSON.stringify(others)}; toasts ${JSON.stringify(await notifications('local'))}; quick pick ${JSON.stringify(await quickPickOf('local'))}; log ${JSON.stringify(containersLog().slice(-15))}`,
          {cause: caught},
        );
      },
    );
    await answerDialog('local', 'OK');
    // The empty picker the command opened first is closed before the dialog, yet the page may still draw it for a moment.
    await waitFor(
      'the picker to be gone',
      async () => (await quickPickOf('local')) === undefined,
      15_000,
    );
    deepStrictEqual(
      [shown.details, shown.buttons, await quickPickOf('local')],
      ['There are no running containers to attach to.', ['OK'], undefined],
    );
  });

  it('F-0603 AC-20 (c3826-gone-other): the same with a second container running opens the container picker in the same window, listing only the remaining one', async () => {
    const gone = runScopedName('c3826-gone-a');
    const stays = runScopedName('c3826-gone-b');
    const otherImage = `${variable('HARNESS_DEVCONTAINER_IMAGE')}-other`;
    await docker('tag', variable('HARNESS_DEVCONTAINER_IMAGE'), otherImage);
    await started(gone, GROUP);
    await started(stays, GROUP, otherImage);
    const label = await containerRowLabel(gone);
    await containerRowLabel(stays);
    await rowMenuActionAfter(
      'local',
      CONTAINERS_VIEW.title,
      label,
      ATTACH,
      async () => {
        await docker('rm', '-f', gone);
        await waitFor(
          'the Containers view to redraw without the container',
          async () =>
            !((await viewRows('local', CONTAINERS_VIEW.title)) ?? []).some(
              shown => shown.label === label,
            ),
          120_000,
        );
      },
    );
    const picker = await waitForQuickPick('local', 60_000);
    await pressEscape('local');
    deepStrictEqual(
      [
        picker.placeholder,
        picker.items.some(item => item.includes(stays)),
        picker.items.some(item => item.includes(gone)),
      ],
      ['Select the container to attach VS Code', true, false],
    );
  });

  it('F-0603 AC-15 (c3826-volume-gone): a volume removed while its row menu stays open, and Explore clicked, opens the volume picker in the same window, listing only the remaining volume', async () => {
    const gone = runScopedName('c3826-vol-a');
    const stays = runScopedName('c3826-vol-b');
    await docker('volume', 'create', gone);
    await docker('volume', 'create', stays);
    try {
      const label = await volumeRowLabel(gone);
      await volumeRowLabel(stays);
      await rowMenuActionAfter(
        'local',
        VOLUMES_VIEW.title,
        label,
        EXPLORE,
        async () => {
          await docker('volume', 'rm', gone);
        },
      );
      const picker = await waitForQuickPick('local', 60_000);
      await pressEscape('local');
      deepStrictEqual(
        [
          picker.placeholder,
          picker.items.some(item => item.includes(gone)),
          picker.items.some(item => item.includes(stays)),
        ],
        ['Select the volume to inspect with Visual Studio Code', false, true],
      );
    } finally {
      await docker('volume', 'rm', '-f', gone, stays);
    }
  });

  it('F-0603 AC-24 (c3826-keybinding): the attach command run with no row is the palette command: with one running and one exited container the picker lists only the running one, and the explore command run with no row is the palette command with the volume picker', async () => {
    const running = runScopedName('c3826-key-run');
    const exited = runScopedName('c3826-key-exit');
    await started(running, GROUP);
    await started(exited, GROUP);
    await docker('stop', exited);
    await startInWindow(
      'local',
      'remote-containers.attachToRunningContainerFromViewlet',
    );
    const picker = await waitForQuickPick('local', 60_000);
    await pressEscape('local');
    const volume = runScopedName('c3826-key-volume');
    await docker('volume', 'create', volume);
    try {
      await startInWindow(
        'local',
        'remote-containers.inspectVolumeFromViewlet',
      );
      const volumes = await waitForQuickPick('local', 60_000);
      await pressEscape('local');
      deepStrictEqual(
        [
          picker.placeholder,
          picker.items.some(item => item.includes(running)),
          picker.items.some(item => item.includes(exited)),
          volumes.placeholder,
          volumes.items.some(item => item.includes(volume)),
        ],
        [
          'Select the container to attach VS Code',
          true,
          false,
          'Select the volume to inspect with Visual Studio Code',
          true,
        ],
      );
    } finally {
      await docker('volume', 'rm', '-f', volume);
    }
  });
});
