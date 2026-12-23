import {deepStrictEqual} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {listedDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  callCommand,
  inWindow,
  nextEmptyWindow,
  readUserSettings,
  startInWindow,
  waitFor,
  windowEvents,
  openWindowNames,
  windowState,
} from '../windows/harness.ts';
import {
  chooseQuickPickRow,
  dialogOf,
  groupedQuickPickRows,
  paletteRun,
  pressEscape,
  quickPickFacts,
  quickPickRows,
} from '../windows/renderer.ts';
import {
  CONNECT_MILLISECONDS,
  folderWindow,
  INSTALL_NEW,
  openedPicker,
  PALETTE_TITLES,
  pickedInto,
  pickerRows,
  pickerSeenDuring,
} from './picker-support.ts';
import {effectsOf, wslPaletteEntries} from './wsl-support.ts';
import {
  closedQuietly,
  connectedEmpty,
  distros,
  importedFixture,
  indicatorFor,
  indicatorOf,
  runPrefix,
  terminate,
} from './wsl-windows-support.ts';

/** How long a row waits for something that should not happen before it reads. */
const SETTLE_MILLISECONDS = 3000;

/** The distros WSL lists now. */
function listedNow(): ReturnType<typeof listedDistros> {
  const listing = runCommand('wsl.exe', ['-l', '-v']);
  return listedDistros(wslText(listing.stdout));
}

/** WSL's default distro and its other names, sorted, without the fixture a row unregisters. */
function defaultAndNames(): string {
  const listed = listedNow().filter(each => !each.name.endsWith('-gone'));
  return JSON.stringify([
    listed.find(each => each.isDefault)?.name,
    listed.map(each => each.name).sort(),
  ]);
}

/** The menu of the remote indicator of window `name`: each row with the separator over it, and the focused one. */
async function indicatorMenu(name: string): Promise<{
  groups: Array<{label: string; separator: string | undefined}>;
  focused: string | undefined;
}> {
  await startInWindow(name, 'workbench.action.remote.showMenu');
  await waitFor(
    'the remote indicator menu',
    async () =>
      (await groupedQuickPickRows(name).catch(() => [])).some(each =>
        each.label.startsWith('Connect to WSL'),
      ),
    30_000,
  );
  const groups = await groupedQuickPickRows(name);
  const focused = (await quickPickRows(name)).find(each => each.focused)?.label;
  return {groups, focused};
}

/** The labels of the menu's group headed `separator`, in order. */
function groupOf(
  groups: ReadonlyArray<{label: string; separator: string | undefined}>,
  separator: string,
): string[] {
  const start = groups.findIndex(each => each.separator === separator);
  if (start < 0) {
    return [];
  }
  const rest = groups.slice(start + 1);
  const next = rest.findIndex(
    each => each.separator !== undefined && each.separator !== '',
  );
  return [
    groups[start]?.label ?? '',
    ...rest.slice(0, next < 0 ? undefined : next).map(each => each.label),
  ];
}

/** The separators of `groups` above the group whose separator is `separator`, in order. */
function separatorsBefore(
  groups: ReadonlyArray<{label: string; separator: string | undefined}>,
  separator: string,
): string[] {
  const start = groups.findIndex(each => each.separator === separator);
  return groups
    .slice(0, Math.max(start, 0))
    .flatMap(each =>
      each.separator === undefined || each.separator === ''
        ? []
        : [each.separator],
    );
}

/**
 * Whether window `name` is still open, by its agent's activations and deactivations; when it is, its events are
 * printed, so a red shows what the agent of a window that should have reloaded reported.
 */
function stillOpen(name: string): boolean {
  const open = openWindowNames().includes(name);
  if (open) {
    console.log(
      `${name} is still open: ${JSON.stringify(windowEvents(name).map(each => each.event))}`,
    );
  }
  return open;
}

describe('the distro picker and the connect commands (card #5656)', function () {
  this.timeout(900_000);
  const prefix = runPrefix();
  const fixtures = {
    zeta: `${prefix}Zeta`,
    alpha: `${prefix}alpha`,
    beta: `${prefix}Beta`,
    gone: `${prefix}gone`,
  };
  const removals: Array<() => void> = [];
  const start = {listing: '', settings: undefined as string | undefined};

  before(() => {
    // Registered out of name order, so WSL's own order is not the picker's.
    for (const name of [
      fixtures.zeta,
      fixtures.alpha,
      fixtures.beta,
      fixtures.gone,
    ]) {
      removals.push(importedFixture(name));
    }
    if (
      !listedNow().some(each => each.name.toLowerCase() === 'docker-desktop')
    ) {
      removals.push(importedFixture('docker-desktop'));
    }
    start.listing = defaultAndNames();
    start.settings = readUserSettings();
  });

  after(() => {
    for (const remove of removals.reverse()) {
      remove();
    }
  });

  it('F-6202 AC-3, AC-4, AC-5, AC-6 (pick-list): the picker has no title, the placeholder, the default first, focused and described, the others by case-insensitive name with wsl1 on the WSL 1 ones, no docker-desktop, and Install New... with its plus icon last', async () => {
    const {installed, wsl1, wsl2, ubuntu1, ubuntu2} = distros();
    const ours = new Set([
      installed,
      wsl1,
      wsl2,
      ubuntu1,
      ubuntu2,
      ...Object.values(fixtures),
    ]);
    try {
      const {rows, title, placeholder} = await openedPicker(
        'local',
        'remote-wsl.connectUsingDistro',
      );
      const listed = rows.filter(each => ours.has(each.label));
      const last = rows.at(-1);
      deepStrictEqual(
        {
          title: title?.trim(),
          placeholder,
          first: [rows[0]?.label, rows[0]?.description, rows[0]?.focused],
          order: listed.map(each => each.label),
          descriptions: listed
            .slice(1)
            .map(each => [each.label, each.description]),
          dockerDesktop: rows.some(
            each => each.label.toLowerCase() === 'docker-desktop',
          ),
          last: [
            last?.label.trim(),
            last?.icons.includes('codicon-plus'),
            last?.description,
          ],
        },
        {
          title: '',
          placeholder: 'Select WSL distro',
          first: [installed, 'default distro', true],
          order: [
            installed,
            fixtures.alpha,
            fixtures.beta,
            fixtures.gone,
            ubuntu1,
            ubuntu2,
            wsl1,
            wsl2,
            fixtures.zeta,
          ],
          descriptions: [
            [fixtures.alpha, ''],
            [fixtures.beta, ''],
            [fixtures.gone, ''],
            [ubuntu1, 'wsl1'],
            [ubuntu2, ''],
            [wsl1, 'wsl1'],
            [wsl2, ''],
            [fixtures.zeta, ''],
          ],
          dockerDesktop: false,
          last: [INSTALL_NEW, true, ''],
        },
      );
    } finally {
      await pressEscape('local');
    }
  });

  it('F-6202 AC-7 (pick-relist): a distro unregistered outside the editor is gone from the next picker', async () => {
    const first = await openedPicker('local', 'remote-wsl.connectUsingDistro');
    await pressEscape('local');
    runCommand('wsl.exe', ['--unregister', fixtures.gone]);
    const second = await openedPicker('local', 'remote-wsl.connectUsingDistro');
    await pressEscape('local');
    deepStrictEqual(
      [
        first.rows.some(each => each.label === fixtures.gone),
        second.rows.some(each => each.label === fixtures.gone),
      ],
      [true, false],
    );
  });

  it('F-6202 AC-13 (pick-escape): Escape in either picker closes it, opens or reloads no window and shows no notification', async () => {
    const before = await effectsOf('local');
    const after = [];
    for (const command of [
      'remote-wsl.connectUsingDistro',
      'remote-wsl.connectUsingDistroInNewWindow',
    ]) {
      await openedPicker('local', command);
      await pressEscape('local');
      await delay(SETTLE_MILLISECONDS);
      after.push(await effectsOf('local'));
    }
    deepStrictEqual(after, [before, before]);
  });

  it('F-6202 AC-8, AC-14 (pick-current): picking a stopped distro turns the folder window into a window of the distro with no folder, ending as "WSL: <distro>", with no prompt and no other window', async () => {
    const {ubuntu2} = distros();
    const from = await folderWindow('pick-current');
    const count = openWindowNames().length;
    terminate(ubuntu2);
    const opened = await pickedInto(
      from,
      'remote-wsl.connectUsingDistro',
      ubuntu2,
    );
    try {
      const state = await windowState(opened);
      deepStrictEqual(
        {
          names: [stillOpen(from), openWindowNames().length],
          window: [state.remoteName, state.folders],
          indicator: await indicatorOf(opened),
          dialog: await dialogOf(opened),
        },
        {
          names: [false, count],
          window: ['wsl', []],
          indicator: indicatorFor(ubuntu2),
          dialog: undefined,
        },
      );
    } finally {
      await closedQuietly(opened);
    }
  });

  it('F-6202 AC-9 (pick-new): picking in the new-window form opens a window of the distro with no folder, and the first window keeps its folder and does not reload', async () => {
    const {ubuntu2} = distros();
    const from = await folderWindow('pick-new');
    const mark = windowEvents(from).length;
    const opened = await pickedInto(
      from,
      'remote-wsl.connectUsingDistroInNewWindow',
      ubuntu2,
    );
    try {
      const [first, second] = await Promise.all([
        windowState(from),
        windowState(opened),
      ]);
      deepStrictEqual(
        {
          first: [
            first.remoteName,
            first.folders.length,
            windowEvents(from)
              .slice(mark)
              .some(each => each.event === 'activated'),
          ],
          second: [second.remoteName, second.folders],
        },
        {first: [null, 1, false], second: ['wsl', []]},
      );
    } finally {
      await closedQuietly(opened);
      await closedQuietly(from);
    }
  });

  it('F-6202 AC-10, AC-11 (pick-default): Connect to WSL turns the window into one of the default distro and its new-window form opens one, with no picker either way', async () => {
    const {installed} = distros();
    const from = await folderWindow('pick-default');
    let current = '';
    let added = '';
    try {
      const currentPicker = await pickerSeenDuring(from, async () => {
        current = await nextEmptyWindow(() =>
          startInWindow(from, 'remote-wsl.connect'),
        );
      });
      await connectedEmpty(current, installed, CONNECT_MILLISECONDS);
      const localBefore = await windowState('local');
      const newPicker = await pickerSeenDuring('local', async () => {
        added = await nextEmptyWindow(() =>
          startInWindow('local', 'remote-wsl.connectInNewWindow'),
        );
      });
      await connectedEmpty(added, installed, CONNECT_MILLISECONDS);
      deepStrictEqual(
        {
          current: [currentPicker, stillOpen(from)],
          added: [newPicker, await windowState('local')],
        },
        {current: [false, false], added: [false, localBefore]},
      );
    } finally {
      await closedQuietly(added);
      await closedQuietly(current);
    }
  });

  it('F-6202 AC-16, AC-24, AC-25 (pick-in-wsl): in a WSL window the picker lists every distro, its own too; a pick reloads that same window onto the picked distro; Connect to WSL from the palette shows the picker, the default first and focused, while the window stays connected', async () => {
    const {installed, ubuntu2} = distros();
    const from = await folderWindow('pick-in-wsl');
    let window = await pickedInto(
      from,
      'remote-wsl.connectUsingDistro',
      ubuntu2,
    );
    try {
      const listed = await openedPicker(
        window,
        'remote-wsl.connectUsingDistro',
      );
      await pressEscape(window);
      const count = openWindowNames().length;
      const own = await pickedInto(
        window,
        'remote-wsl.connectUsingDistro',
        ubuntu2,
      );
      const reloadedOwn = [stillOpen(window), openWindowNames().length];
      window = own;
      const other = await pickedInto(
        window,
        'remote-wsl.connectUsingDistro',
        installed,
      );
      const reloadedOther = [
        stillOpen(window),
        openWindowNames().length,
        await dialogOf(other),
      ];
      window = other;
      await paletteRun(window, 'WSL: Connect to WSL');
      const palette = await pickerRows(window);
      await connectedEmpty(window, installed, 30_000);
      await pressEscape(window);
      deepStrictEqual(
        {
          listed: [
            listed.placeholder,
            listed.rows.some(each => each.label === ubuntu2),
            listed.rows.some(each => each.label === installed),
          ],
          reloadedOwn,
          reloadedOther,
          palette: [
            palette[0]?.label,
            palette[0]?.focused,
            palette[0]?.description,
          ],
        },
        {
          listed: ['Select WSL distro', true, true],
          reloadedOwn: [false, count],
          reloadedOther: [false, count, undefined],
          palette: [installed, true, 'default distro'],
        },
      );
    } finally {
      await closedQuietly(window);
    }
  });

  it('F-6202 AC-2, AC-22 (pick-menu): the remote menu’s WSL group holds Connect to WSL, focused, then Connect to WSL using Distro..., with core’s Install group never above it; with wsl.openInNewWindow set it holds their new-window forms', async () => {
    const plain = await indicatorMenu('local');
    await pressEscape('local');
    await inWindow('local', 'setContext', 'wsl.openInNewWindow', true);
    let newWindow;
    try {
      newWindow = await indicatorMenu('local');
      await pressEscape('local');
    } finally {
      await inWindow('local', 'setContext', 'wsl.openInNewWindow', false);
    }
    deepStrictEqual(
      {
        plain: [
          groupOf(plain.groups, 'WSL'),
          plain.focused,
          separatorsBefore(plain.groups, 'WSL').includes('Install'),
        ],
        newWindow: groupOf(newWindow.groups, 'WSL'),
      },
      {
        plain: [
          ['Connect to WSL', 'Connect to WSL using Distro...'],
          'Connect to WSL',
          false,
        ],
        newWindow: [
          'Connect to WSL in New Window',
          'Connect to WSL using Distro in New Window...',
        ],
      },
    );
  });

  it('F-6202 AC-12 (pick-menu-run): Connect to WSL from the remote menu turns the window into one of the default distro, and Connect to WSL using Distro... opens the picker', async () => {
    const {installed} = distros();
    const from = await folderWindow('pick-menu-run');
    let current = '';
    try {
      await indicatorMenu('local');
      await chooseQuickPickRow('local', 'Connect to WSL using Distro...');
      const picker = await pickerRows('local');
      const placeholder = (await quickPickFacts('local'))?.placeholder;
      await pressEscape('local');
      current = await nextEmptyWindow(async () => {
        await indicatorMenu(from);
        await chooseQuickPickRow(from, 'Connect to WSL');
      });
      await connectedEmpty(current, installed, CONNECT_MILLISECONDS);
      deepStrictEqual(
        [picker[0]?.label, placeholder, stillOpen(from)],
        [installed, 'Select WSL distro', false],
      );
    } finally {
      await closedQuietly(current);
    }
  });

  it('F-6202 AC-1 (pick-palette): the palette lists the four connect commands for "WSL: Connect" in a window with no folder and in one with a folder', async () => {
    const from = await folderWindow('pick-palette');
    try {
      const entries = [
        await wslPaletteEntries('local'),
        await wslPaletteEntries(from),
      ].map(listed => PALETTE_TITLES.filter(title => listed.includes(title)));
      deepStrictEqual(entries, [PALETTE_TITLES, PALETTE_TITLES]);
    } finally {
      await closedQuietly(from);
    }
  });
  it('F-6202 AC-21 (pick-new-window-ids): on Windows remote-wsl.newWindow and remote-wsl.newWindowForDistro are known commands that change nothing', async () => {
    const before = await effectsOf('local');
    const called = [];
    for (const command of [
      'remote-wsl.newWindow',
      'remote-wsl.newWindowForDistro',
    ]) {
      called.push((await callCommand('local', command)).rejection);
    }
    await delay(SETTLE_MILLISECONDS);
    deepStrictEqual(
      [called, await effectsOf('local'), defaultAndNames()],
      [[undefined, undefined], before, start.listing],
    );
  });

  it('F-6202 AC-23 (pick-unchanged): after every connect of these rows WSL’s default distro and list are as they were and no setting was written', () => {
    deepStrictEqual(
      [defaultAndNames(), readUserSettings()],
      [start.listing, start.settings],
    );
  });
});
