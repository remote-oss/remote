/**
 * @fileoverview The order the view gives BR-14's Windows-form entries (card coverage-122, F-5104 AC-52): the
 * alphabetical setting orders by the recorded strings, so the rows fall by the characters of what the store holds,
 * not by the characters of the forms the rows show, on a [linux-arm64] client and on a [windows-x64] one.
 */

import {deepStrictEqual} from 'node:assert';
import {
  inWindow,
  readUserSettings,
  restoreUserSettings,
  setStandInModes,
  userSettings,
} from '../windows/harness.ts';
import {drawnRows, foldersSettled} from '../windows/explorer-folders.ts';

/** The launch's first window and the view it shows. */
const LOCAL = 'local';

/** The interface version the explorer speaks, which the stand-in's answers carry. */
const VERSION = {major: 1, minor: 0};

/** The one host of the row, and the ten entries it records, in the order the row seeds them. */
const FORMS_HOST = 'c2241-forms-host';
const SEEDED: ReadonlyArray<
  readonly [path: string, kind: 'folder' | 'workspace']
> = [
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\Users\\u\\proj', 'folder'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['c:\\Users\\u\\lower', 'folder'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:/Users/u/fwd', 'folder'],
  ['/C:/Users/u/uri-upper', 'folder'],
  ['/c:/Users/u/uri-lower', 'folder'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['D:\\Data\\Beta', 'folder'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\Users\\u\\ws.code-workspace', 'workspace'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\', 'folder'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['C:\\Users\\u\\trail\\', 'folder'],
  ['\\\\srv\\share\\unc', 'folder'],
];

/** The rows the view draws under the host on a [linux-arm64] client, in order: each the label and the description. */
const FORMS: ReadonlyArray<readonly [label: string, description: string]> = [
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['uri-upper', 'c:/Users/u/uri-upper'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['uri-lower', 'c:/Users/u/uri-lower'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['fwd', 'c:/Users/u/fwd'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['', 'c:\\'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['proj', 'c:\\Users\\u\\proj'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['', 'c:\\Users\\u\\trail\\'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['ws (Workspace)', 'c:\\Users\\u\\ws.code-workspace'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['Beta', 'd:\\Data\\Beta'],
  ['unc', '/\\\\srv\\share\\unc'],
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['lower', 'c:\\Users\\u\\lower'],
];

/** The descriptions that a [windows-x64] client shows differently from a [linux-arm64] one, by label. */
const WINDOWS_DESCRIPTIONS: ReadonlyMap<string, string> = new Map([
  // windows-form: the Windows-form paths the recent-folders history must read and show, which are the data under test
  ['fwd', 'c:\\Users\\u\\fwd'],
  ['unc', '//srv/share/unc'],
]);

/** The rows of this client: the order is the recorded strings' on both, the descriptions are the client's column. */
function rowsOfClient(windows: boolean): typeof FORMS {
  return FORMS.map(([label, description]) => [
    label,
    (windows ? WINDOWS_DESCRIPTIONS.get(label) : undefined) ?? description,
  ]);
}

/** Seeds the ten entries, sets the alphabetical order, and reads the rows the view draws under the host. */
async function alphabeticalRows(expected: typeof FORMS): Promise<string[][]> {
  setStandInModes({
    'remote-internal.getConfiguredHostnames': {
      answer: {interfaceVersion: VERSION, hostnames: [FORMS_HOST]},
    },
    'remote-internal.getSshFoldersHistory': {
      answer: {
        interfaceVersion: VERSION,
        hosts: [
          {
            hostKey: FORMS_HOST,
            entries: SEEDED.map(([recorded, kind]) => ({path: recorded, kind})),
          },
        ],
      },
    },
  });
  const saved = readUserSettings();
  try {
    await userSettings({'remote-explorer.foldersSortOrder': 'alphabetical'});
    await inWindow(LOCAL, 'remoteTargets.focus');
    await inWindow(LOCAL, 'remote-explorer.refresh');
    await foldersSettled(
      LOCAL,
      FORMS_HOST,
      expected.map(([, description]) => description),
    );
    return (await drawnRows(LOCAL))
      .filter(each => each.level === 3)
      .map(({label, description}) => [label, description]);
  } finally {
    restoreUserSettings(saved);
  }
}

describe('the Windows-form entries under the alphabetical setting (card coverage-122, F-5104)', function () {
  this.timeout(300_000);

  it("F-5104 AC-52 (c2241-forms-order-linux): the [linux-arm64] case — alphabetical orders BR-14's Windows-form entries by the recorded strings, not by the shown ones", async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    deepStrictEqual(await alphabeticalRows(FORMS), FORMS);
  });

  it("F-5104 AC-52 (c2241-forms-order-windows): the [windows-x64] case — alphabetical orders BR-14's Windows-form entries by the recorded strings, each row showing the Windows column", async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const expected = rowsOfClient(true);
    deepStrictEqual(await alphabeticalRows(expected), expected);
  });
});
