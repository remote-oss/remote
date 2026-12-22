/**
 * @fileoverview The recent folders on the three client systems (card #4265, F-5104 AC-50 and AC-51): one history the
 * stand-in companion answers, and the view each client builds from it. The rows assert the column of the system they
 * run on, so the Linux runs prove the [linux-arm64] column, hosted Windows the [windows-x64] one and hosted macOS that
 * its view is the Linux one and that "Connect in New Window..." stays in the running application.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {
  editorLogsFolder,
  inWindow,
  readUserSettings,
  restoreUserSettings,
  setStandInModes,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  rowAction,
  rowContextMenu,
  rowTooltip,
  titleAction,
} from '../windows/renderer.ts';
import {VIEW} from '../windows/explorer-rows.ts';
import {folderRowsOf, foldersSettled} from '../windows/explorer-folders.ts';

/** The launch's first window. */
const LOCAL = 'local';

/** The interface version the explorer speaks, which the stand-in's answers carry. */
const VERSION = {major: 1, minor: 0};

const POSIX_HOST = 'c265-posix-host';
const FORMS_HOST = 'c265-forms-host';
const REFRESH = 'Refresh';
const CURRENT = 'Connect in Current Window...';
const IN_NEW = 'Connect in New Window...';
const REMOVE = 'Remove from Recent List';

/** Whether this client is the Windows one, whose column of the tables differs. */
const WINDOWS = process.platform === 'win32';

/** A history entry the stand-in answers: a path and its kind. */
interface Entry {
  path: string;
  kind: 'folder' | 'workspace';
}

/** The first entry of the POSIX history, the folder the new-window row opens. */
const BRAVO: Entry = {path: '/home/u/w/bravo', kind: 'folder'};

/** The POSIX history, most recently used first, and the rows it gives on every client: label and description. */
const POSIX: ReadonlyArray<readonly [Entry, string]> = [
  [BRAVO, 'bravo'],
  [{path: '/home/u/w/zz/aaa-label', kind: 'folder'}, 'aaa-label'],
  [{path: '/home/u/w/alpha', kind: 'folder'}, 'alpha'],
  [{path: '/home/u/w/ws.code-workspace', kind: 'workspace'}, 'ws (Workspace)'],
  [{path: '/home/u/w/Charlie', kind: 'folder'}, 'Charlie'],
  [{path: '/home/u/w/_under', kind: 'folder'}, '_under'],
  [{path: '/home/u/w/UP.CODE-WORKSPACE', kind: 'folder'}, 'UP.CODE-WORKSPACE'],
];

/** The alphabetical order of the POSIX history, by the full paths. */
const ALPHABETICAL = [
  'Charlie',
  'UP.CODE-WORKSPACE',
  '_under',
  'alpha',
  'bravo',
  'ws (Workspace)',
  'aaa-label',
];

/**
 * BR-14's second table under one alias: the recorded entry, its label, and the description and tooltip path on a
 * [linux-arm64] client and on a [windows-x64] one.
 */
const FORMS: ReadonlyArray<
  readonly [recorded: string, label: string, linux: string, windows: string]
> = [
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\Users\\u\\proj', 'proj', 'c:\\Users\\u\\proj', 'c:\\Users\\u\\proj'],
  [
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\lower',
    'lower',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\lower',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\lower',
  ],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:/Users/u/fwd', 'fwd', 'c:/Users/u/fwd', 'c:\\Users\\u\\fwd'],
  [
    '/C:/Users/u/uri-upper',
    'uri-upper',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:/Users/u/uri-upper',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:/Users/u/uri-upper',
  ],
  [
    '/c:/Users/u/uri-lower',
    'uri-lower',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:/Users/u/uri-lower',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:/Users/u/uri-lower',
  ],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['D:\\Data\\Beta', 'Beta', 'd:\\Data\\Beta', 'd:\\Data\\Beta'],
  [
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'C:\\Users\\u\\ws.code-workspace',
    'ws (Workspace)',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\ws.code-workspace',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\ws.code-workspace',
  ],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\', '', 'c:\\', 'c:\\'],
  [
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'C:\\Users\\u\\trail\\',
    '',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\trail\\',
    // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
    'c:\\Users\\u\\trail\\',
  ],
  ['\\\\srv\\share\\unc', 'unc', '/\\\\srv\\share\\unc', '//srv/share/unc'],
];

/** Answers the companion's two calls with `entries` under `alias`. */
function answerHistory(
  alias: string,
  entries: readonly Entry[],
  more: Readonly<Record<string, unknown>> = {},
): void {
  setStandInModes({
    ...more,
    'remote-internal.getConfiguredHostnames': {
      answer: {interfaceVersion: VERSION, hostnames: [alias]},
    },
    'remote-internal.getSshFoldersHistory': {
      answer: {
        interfaceVersion: VERSION,
        hosts: [{hostKey: alias, entries}],
      },
    },
  });
}

/** Refreshes the view of the first window and waits for the folder rows `descriptions` of `alias`. */
async function shown(
  alias: string,
  descriptions: readonly string[],
): Promise<void> {
  await inWindow(LOCAL, 'remoteTargets.focus');
  await titleAction(LOCAL, VIEW, REFRESH);
  await foldersSettled(LOCAL, alias, [...descriptions]);
}

/**
 * The windows the editor has opened since it started, counted as the `window<N>` folders of its newest log session:
 * the stand-in resolves nothing, so a window opened on an SSH folder never reports to the harness and the harness's own
 * list cannot count it.
 */
function windowsOpened(): number {
  const root = editorLogsFolder();
  const sessions = readdirSync(root).sort();
  const newest = sessions.at(-1);
  if (newest === undefined) {
    throw new Error(`the editor's log folder ${root} holds no session`);
  }
  return readdirSync(path.join(root, newest)).filter(each =>
    /^window\d+$/u.test(each),
  ).length;
}

/** The editor's log folder and its newest session folder, listed for a failure to show what the count read. */
function logListing(): string {
  const root = editorLogsFolder();
  const sessions = readdirSync(root).sort();
  const newest = sessions.at(-1);
  return JSON.stringify({
    sessions,
    newest:
      newest === undefined ? [] : readdirSync(path.join(root, newest)).sort(),
  });
}

/** The main processes of the editor the run started: its executable without a `--type=` argument. */
function mainProcesses(): number[] {
  const executable = variable('HARNESS_EDITOR_EXECUTABLE');
  return execFileSync('ps', ['-A', '-o', 'pid=,command='], {encoding: 'utf8'})
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.includes(executable) && !line.includes('--type='))
    .map(line => Number(line.split(' ')[0]));
}

describe('the recent folders on each client system (card #4265, F-5104)', function () {
  this.timeout(300_000);

  it('F-5104 AC-50, AC-51 (c265-posix): a history of POSIX paths gives this client the Linux labels, descriptions, tooltips, context menu and both sort orders', async () => {
    const saved = readUserSettings();
    answerHistory(
      POSIX_HOST,
      POSIX.map(([entry]) => entry),
    );
    try {
      await userSettings({
        'remote-explorer.foldersSortOrder': 'most recently used',
      });
      await shown(
        POSIX_HOST,
        POSIX.map(([entry]) => entry.path),
      );
      const recent = (await folderRowsOf(LOCAL, POSIX_HOST)).map(
        ({label, description}) => [label, description],
      );
      // One hover at a time: the editor shows a single tooltip, so concurrent reads would all get the last row's.
      const tooltips: string[] = [];
      for (const [, label] of POSIX) {
        tooltips.push(await rowTooltip(LOCAL, VIEW, label));
      }
      const menu = await rowContextMenu(LOCAL, VIEW, 'bravo');
      await userSettings({
        'remote-explorer.foldersSortOrder': 'alphabetical',
      });
      await titleAction(LOCAL, VIEW, REFRESH);
      await foldersSettled(
        LOCAL,
        POSIX_HOST,
        POSIX.map(([entry]) => entry.path).sort(),
      );
      const alphabetical = (await folderRowsOf(LOCAL, POSIX_HOST)).map(
        ({label}) => label,
      );
      deepStrictEqual(
        {recent, tooltips, menu, alphabetical},
        {
          recent: POSIX.map(([entry, label]) => [label, entry.path]),
          tooltips: POSIX.map(([entry]) => `'${entry.path}' on ${POSIX_HOST}`),
          menu: [CURRENT, IN_NEW, REMOVE],
          alphabetical: ALPHABETICAL,
        },
      );
    } finally {
      restoreUserSettings(saved);
      await userSettings({
        'remote-explorer.foldersSortOrder': 'most recently used',
      });
    }
  });

  it('F-5104 AC-51 (c265-forms): each Windows-form entry shows the label of BR-14’s second table and the description and tooltip path of this client’s column', async () => {
    await userSettings({
      'remote-explorer.foldersSortOrder': 'most recently used',
    });
    /** This client's column of the table for an entry. */
    function columnOf([, , linux, windows]: (typeof FORMS)[number]): string {
      return WINDOWS ? windows : linux;
    }
    answerHistory(
      FORMS_HOST,
      FORMS.map(([recorded]) => ({path: recorded, kind: 'folder'})),
    );
    await shown(FORMS_HOST, FORMS.map(columnOf));
    const rows = (await folderRowsOf(LOCAL, FORMS_HOST)).map(
      ({label, description}) => [label, description],
    );
    // A tooltip is read by its row's label, which the two empty-label entries share: each of those is read alone.
    const tooltips = new Map<string, string>();
    for (const entry of FORMS.filter(([, label]) => label !== '')) {
      tooltips.set(entry[0], await rowTooltip(LOCAL, VIEW, entry[1]));
    }
    for (const entry of FORMS.filter(([, label]) => label === '')) {
      answerHistory(FORMS_HOST, [{path: entry[0], kind: 'folder'}]);
      await shown(FORMS_HOST, [columnOf(entry)]);
      tooltips.set(entry[0], await rowTooltip(LOCAL, VIEW, ''));
    }
    deepStrictEqual(
      {
        rows,
        tooltips: FORMS.map(([recorded]) => tooltips.get(recorded)),
      },
      {
        rows: FORMS.map(entry => [entry[1], columnOf(entry)]),
        tooltips: FORMS.map(entry => `'${columnOf(entry)}' on ${FORMS_HOST}`),
      },
    );
  });

  it('F-5104 AC-50 (c265-new-window): Connect in New Window... on a folder row opens one new window in the running application, with no second main process', async function () {
    if (process.platform !== 'darwin') {
      this.skip();
    }
    answerHistory(POSIX_HOST, [BRAVO], {
      'remote-internal.openRemoteSshTarget': {openWindow: true},
    });
    await shown(POSIX_HOST, [BRAVO.path]);
    const before = {windows: windowsOpened(), mains: mainProcesses()};
    await rowAction(LOCAL, VIEW, 'bravo', IN_NEW);
    await waitFor(
      'one more window',
      () => Promise.resolve(windowsOpened() === before.windows + 1),
      60_000,
    ).catch((failure: unknown) => {
      throw new Error(
        `${(failure as Error).message}; the editor's log folder holds ${logListing()}`,
        {cause: failure},
      );
    });
    // Time for a second window or application to show, if the action were to start one.
    await new Promise(resolve => setTimeout(resolve, 5000));
    deepStrictEqual(
      {windows: windowsOpened(), mains: mainProcesses()},
      {windows: before.windows + 1, mains: before.mains},
    );
  });
});
