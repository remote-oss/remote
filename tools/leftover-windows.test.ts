import {deepStrictEqual} from 'node:assert';
import {createRequire} from 'node:module';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  type DisplayStep,
  displayStepFor,
  INERT_DISPLAY_STEP,
} from '../tests/acceptance/windows/display.ts';

/** The part of the windows maintenance these rows call, from a bundle the rows make: its record is the module's own, and a row wants it fresh. */
interface Maintenance {
  closeLeftoverWindows(step?: DisplayStep): Promise<void>;
}

/** The commands window `name` was sent, in the folder of the agents' files; a line that only withdraws one is no command. */
function commandsOf(folder: string, name: string): string[] {
  const file = path.join(folder, `${name}.commands.jsonl`);
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(line => line !== '')
        .flatMap(line => {
          const {command} = JSON.parse(line) as {command?: string};
          return command === undefined ? [] : [command];
        })
    : [];
}

/** A window whose agent reported `events`, in order, in `folder`. */
function windowReporting(folder: string, name: string, events: string[]): void {
  writeFileSync(
    path.join(folder, `${name}.events.jsonl`),
    events.map(event => `${JSON.stringify({event})}\n`).join(''),
  );
}

/** Makes every window of `names` that is sent a close deactivate at once, as an agent that closes its window does; it gives the timer the caller ends. */
function windowsThatClose(folder: string, names: string[]): NodeJS.Timeout {
  const answered = new Set<string>();
  return setInterval(() => {
    for (const name of names) {
      if (
        !answered.has(name) &&
        commandsOf(folder, name).includes('workbench.action.closeWindow')
      ) {
        answered.add(name);
        appendFileSync(
          path.join(folder, `${name}.events.jsonl`),
          `${JSON.stringify({event: 'deactivated'})}\n`,
        );
      }
    }
  }, 20);
}

/** Builds the maintenance module as the bundle `outfile`, so a row can require it as a fresh module. */
async function buildMaintenanceBundle(outfile: string): Promise<void> {
  const {build} = await import('esbuild');
  await build({
    entryPoints: [
      path.join(
        import.meta.dirname,
        '..',
        'tests',
        'acceptance',
        'windows',
        'maintenance.ts',
      ),
    ],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    logLevel: 'silent',
  });
}

/** The pid files folder a row's launch points at, with the value the launch's variable held before the row. */
function prepareWindowsFolder(prefix: string): {
  folder: string;
  previous: string | undefined;
} {
  const folder = mkdtempSync(path.join(tmpdir(), prefix));
  mkdirSync(path.join(folder, 'pids'));
  const previous = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
  process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = path.join(folder, 'pids');
  return {folder, previous};
}

/** Ends a row's windows folder: restores the launch's variable and removes the folder. */
function endWindowsFolder(prepared: {
  folder: string;
  previous: string | undefined;
}): void {
  if (prepared.previous === undefined) {
    delete process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
  } else {
    process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = prepared.previous;
  }
  rmSync(prepared.folder, {recursive: true, force: true});
}

describe('the teardown that closes the windows a row left (card #2936)', () => {
  let bundleFolder = '';
  let maintenance: Maintenance;
  let folder = '';
  let previous: string | undefined;
  let answering: NodeJS.Timeout | undefined;

  before(async () => {
    bundleFolder = mkdtempSync(path.join(tmpdir(), 'leftover-windows-bundle-'));
    const bundle = path.join(bundleFolder, 'maintenance.cjs');
    await buildMaintenanceBundle(bundle);
    maintenance = createRequire(import.meta.url)(bundle) as Maintenance;
  });

  after(() => {
    rmSync(bundleFolder, {recursive: true, force: true});
  });

  beforeEach(() => {
    ({folder, previous} = prepareWindowsFolder('leftover-windows-'));
  });

  afterEach(() => {
    clearInterval(answering);
    endWindowsFolder({folder, previous});
  });

  it('#3856: on Windows the display step sees no window and closes none, and asks no key driver, which a Windows runner has not', async () => {
    deepStrictEqual(
      [
        await INERT_DISPLAY_STEP.windows(),
        await INERT_DISPLAY_STEP.pidOf('1'),
        await INERT_DISPLAY_STEP.editorPid(),
        await INERT_DISPLAY_STEP.mayClose('1'),
        await INERT_DISPLAY_STEP.liveTitles(),
      ],
      [[], undefined, undefined, false, []],
    );
  });

  it('#4512: only Linux has the X display step: Windows and macOS get the inert one, which asks no key driver, and any other platform too', () => {
    const xserver = {...INERT_DISPLAY_STEP};
    deepStrictEqual(
      (['linux', 'darwin', 'win32', 'freebsd'] as const).map(
        platform => displayStepFor(platform, () => xserver) === xserver,
      ),
      [true, false, false, false],
    );
  });

  it('#2936: it closes each window that is open and never `local`, and sends nothing to a window that has closed', async () => {
    windowReporting(folder, 'w1', ['activated']);
    windowReporting(folder, 'w2', ['activated']);
    windowReporting(folder, 'w3', ['activated', 'deactivated']);
    windowReporting(folder, 'local', ['activated']);
    answering = windowsThatClose(folder, ['w1', 'w2', 'w3', 'local']);
    await maintenance.closeLeftoverWindows(stepOf(new Map(), undefined).step);
    deepStrictEqual(
      ['w1', 'w2', 'w3', 'local'].map(name => commandsOf(folder, name)),
      [
        ['workbench.action.closeWindow'],
        ['workbench.action.closeWindow'],
        [],
        [],
      ],
    );
  });

  it('#2936: with every window but `local` closed it sends nothing', async () => {
    windowReporting(folder, 'w1', ['activated', 'deactivated']);
    windowReporting(folder, 'local', ['activated']);
    await maintenance.closeLeftoverWindows(stepOf(new Map(), undefined).step);
    deepStrictEqual(
      ['w1', 'local'].map(name => commandsOf(folder, name)),
      [[], []],
    );
  });
});

/** One window of the display a display step stands in for: its name, its managedness, the pid the display gives it, whether it asks the manager for a close, and whether a close takes. */
interface DisplayWindow {
  name: string;
  managed: boolean;
  windowPid: string | undefined;
  acceptsClose: boolean;
  closes: boolean;
}
/** A display step over `table`, whose editor is `editor`; a close takes only when the window says it will, and the step says which windows it closed, and which pid reads it made. */
function stepOf(
  table: Map<string, DisplayWindow>,
  editor: string | undefined,
  live: string[] | 'unknown' = [],
): {closed: string[]; pidReads: string[]; step: DisplayStep} {
  const closed: string[] = [];
  const pidReads: string[] = [];
  const step: DisplayStep = {
    windows: () =>
      Promise.resolve(
        [...table.entries()].map(([windowId, each]) => ({
          id: windowId,
          name: each.name,
          managed: each.managed,
        })),
      ),
    pidOf: windowId => {
      pidReads.push(windowId);
      return Promise.resolve(table.get(windowId)?.windowPid);
    },
    editorPid: () => Promise.resolve(editor),
    liveTitles: () => Promise.resolve(live === 'unknown' ? undefined : live),
    mayClose: windowId =>
      Promise.resolve(table.get(windowId)?.acceptsClose ?? false),
    close: windowId => {
      closed.push(windowId);
      if (table.get(windowId)?.closes) {
        table.delete(windowId);
      }
      return Promise.resolve();
    },
  };
  return {closed, pidReads, step};
}

describe('the leftover close on the display (card #3210)', () => {
  let bundleFolder = '';
  let maintenance: Maintenance;
  let folder = '';
  let previous: string | undefined;
  let answering: NodeJS.Timeout | undefined;

  beforeEach(async () => {
    // The close's record is the module's own: the rows take a bundle of their own, so each starts with a display it has not settled.
    bundleFolder = mkdtempSync(path.join(tmpdir(), 'display-leftover-bundle-'));
    const bundlePath = path.join(bundleFolder, 'maintenance.cjs');
    await buildMaintenanceBundle(bundlePath);
    maintenance = createRequire(import.meta.url)(bundlePath) as Maintenance;
    ({folder, previous} = prepareWindowsFolder('display-leftover-'));
  });

  afterEach(() => {
    clearInterval(answering);
    endWindowsFolder({folder, previous});
  });

  /** A managed top-level of a row's display table: its name, the pid the display gives it, and whether it asks the manager for a close. */
  function displayWindowOf(
    name: string,
    windowPid: string | undefined,
    acceptsClose: boolean,
  ): DisplayWindow {
    return {
      name,
      managed: true,
      windowPid,
      acceptsClose,
      closes: true,
    };
  }

  /** The nameless X child a top-level draws: the manager does not manage it, so the display pass never targets it. */
  function childOf(windowPid: string): DisplayWindow {
    return {
      name: '',
      managed: false,
      windowPid,
      acceptsClose: true,
      closes: true,
    };
  }

  /**
   * What the display's close passes closed: the first pass settled the launch's own windows `own`, a row left `left`
   * behind while it ran, and the next `passes` (one) pass did the rest.
   */
  async function passesOf(
    own: Array<[string, DisplayWindow]>,
    left: Array<[string, DisplayWindow]>,
    editor: string | undefined,
    passes = 1,
    live: string[] | 'unknown' = [],
  ): Promise<string[]> {
    const table = new Map<string, DisplayWindow>(own);
    const {closed, step} = stepOf(table, editor, live);
    await maintenance.closeLeftoverWindows(step);
    for (const [windowId, window] of left) {
      table.set(windowId, window);
    }
    for (let pass = 0; pass < passes; pass++) {
      await maintenance.closeLeftoverWindows(step);
    }
    return closed;
  }

  it('settles the launch\u2019s own window on the first pass, so a launch that does not title its windows never closes its local window', async () => {
    deepStrictEqual(
      await passesOf(
        [
          // The launch's local window in a launch that sets no window title: no bracketed folder, and no harness name in its title.
          ['1', displayWindowOf('Welcome - VSCodium - Insiders', '42', true)],
          ['2', childOf('42')],
        ],
        [['3', displayWindowOf('VSCodium - Insiders', '42', true)]],
        '42',
      ),
      ['3'],
    );
  });

  it('closes the editor top-level a row left, and not the launch\u2019s folder-less window or its children', async () => {
    deepStrictEqual(
      await passesOf(
        [
          ['1', displayWindowOf('[]', '42', true)],
          ['2', childOf('42')],
        ],
        [['4', displayWindowOf('VSCodium - Insiders', '42', true)]],
        '42',
      ),
      ['4'],
    );
  });

  it('never closes a window that shows the title a live agent\u2019s page shows, whatever the title is: a reloaded window shows the editor\u2019s default one for a while (card #3722)', async () => {
    const own: Array<[string, DisplayWindow]> = [
      ['1', displayWindowOf('[]', '42', true)],
    ];
    const reloaded: Array<[string, DisplayWindow]> = [
      ['3', displayWindowOf('Welcome - VSCodium - Insiders', '42', true)],
    ];
    deepStrictEqual(
      [
        await passesOf(own, reloaded, '42', 1, [
          'Welcome - VSCodium - Insiders',
        ]),
        await passesOf(own, reloaded, '42', 1, []),
      ],
      [[], ['3']],
    );
  });

  it('closes a leftover whose title no live agent\u2019s page shows, and a window of another title is not spared by a live one (card #3722)', async () => {
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('[]', '42', true)]],
        [
          ['3', displayWindowOf('Welcome - VSCodium - Insiders', '42', true)],
          ['4', displayWindowOf('VSCodium - Insiders', '42', true)],
        ],
        '42',
        1,
        ['Welcome - VSCodium - Insiders'],
      ),
      ['4'],
    );
  });

  /** A display with the launch's own window `1`, after the first pass that settles it: its table, what was closed, and the step. */
  async function afterFirstPass() {
    const table = new Map<string, DisplayWindow>([
      ['1', displayWindowOf('[]', '42', true)],
    ]);
    const {closed, step} = stepOf(table, '42', []);
    await maintenance.closeLeftoverWindows(step);
    return {table, closed, step};
  }

  /** The windows of a pass whose display shows `title` for window `3` at its first read of the windows and `later` at every read after it. */
  async function retitledPass(title: string, later: string): Promise<string[]> {
    const {table, closed, step} = await afterFirstPass();
    table.set('3', displayWindowOf(title, '42', true));
    let reads = 0;
    await maintenance.closeLeftoverWindows({
      ...step,
      windows: async () => {
        reads += 1;
        const listed = await step.windows();
        return reads === 1
          ? listed
          : listed.map(each =>
              each.id === '3' ? {...each, name: later} : each,
            );
      },
    });
    return closed;
  }

  it('judges a window by its title at the second read of the windows: one whose title applied after the first read is no leftover (card #3722)', async () => {
    deepStrictEqual(
      [
        await retitledPass('Welcome - VSCodium - Insiders', '[]'),
        await retitledPass(
          'Welcome - VSCodium - Insiders',
          'Welcome - VSCodium - Insiders',
        ),
      ],
      [[], ['3']],
    );
  });

  it('leaves to the next pass a window whose title changed between the two reads, whichever skip its new title meets (card #3722)', async () => {
    deepStrictEqual(
      await retitledPass(
        'VSCodium - Insiders',
        'file.ts - VSCodium - Insiders',
      ),
      [],
    );
  });

  it('leaves to the next pass a window that came in between the two reads, and closes it then (card #3722)', async () => {
    const {table, closed, step} = await afterFirstPass();
    let reads = 0;
    const late: DisplayStep = {
      ...step,
      windows: async () => {
        reads += 1;
        if (reads === 2) {
          table.set('3', displayWindowOf('VSCodium - Insiders', '42', true));
        }
        return step.windows();
      },
    };
    await maintenance.closeLeftoverWindows(late);
    const afterFirst = [...closed];
    await maintenance.closeLeftoverWindows(step);
    deepStrictEqual([afterFirst, closed], [[], ['3']]);
  });

  it('closes nothing in a pass that cannot tell an open agent\u2019s page, whatever windows the display holds (card #3722)', async () => {
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('[]', '42', true)]],
        [['3', displayWindowOf('VSCodium - Insiders', '42', true)]],
        '42',
        1,
        'unknown',
      ),
      [],
    );
  });

  it('closes nothing on the display of a window whose agent reports, which the named loop closes by its agent', async () => {
    windowReporting(folder, 'harness', ['activated']);
    answering = windowsThatClose(folder, ['harness']);
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('harness', '42', true)]],
        [['2', displayWindowOf('VSCodium - Insiders', '42', true)]],
        '42',
      ),
      ['2'],
    );
  });

  it('settles a top-level\u2019s close once, so a window that will not close re-asks its close on every later pass without another settle', async function () {
    this.timeout(60_000);
    // The row drives its own passes: it measures the settle the first ask spends, between them.
    const table = new Map<string, DisplayWindow>([
      ['1', displayWindowOf('[]', '42', true)],
    ]);
    const {closed, pidReads, step} = stepOf(table, '42');
    await maintenance.closeLeftoverWindows(step);
    table.set('2', {
      name: 'VSCodium - Insiders',
      managed: true,
      windowPid: '42',
      acceptsClose: true,
      closes: false,
    });
    await maintenance.closeLeftoverWindows(step);
    // The first ask settles: the settle polls the window's pid, one read at a time, for the 30 s bound.
    const firstSettle = pidReads.filter(read => read === '2').length;
    await maintenance.closeLeftoverWindows(step);
    const reAskReads =
      pidReads.filter(read => read === '2').length - firstSettle;
    deepStrictEqual(
      {closed, firstSettled: firstSettle > 20, reAskReads},
      {closed: ['2', '2'], firstSettled: true, reAskReads: 2},
    );
  });

  it('names the editor from the launch\u2019s folderless window while its recorded agents name no group, so a pass before any agent is recorded still closes a row\u2019s window', async () => {
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('[]', '42', true)]],
        [['3', displayWindowOf('VSCodium - Insiders', '42', true)]],
        undefined,
      ),
      ['3'],
    );
  });

  it('closes no top-level of another client, by its pid or by the lack of one', async () => {
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('[]', '42', true)]],
        [
          ['2', displayWindowOf('VSCodium - Insiders', '99', true)],
          ['3', displayWindowOf('VSCodium - Insiders', undefined, true)],
        ],
        '42',
      ),
      [],
    );
  });

  it('skips a top-level that does not accept a close, and tells of it once', async () => {
    deepStrictEqual(
      await passesOf(
        [['1', displayWindowOf('[]', '42', true)]],
        [['2', displayWindowOf('VSCodium - Insiders', '42', false)]],
        '42',
        2,
      ),
      [],
    );
  });
});
