/**
 * @fileoverview The order the view gives BR-14's Windows-form entries (card coverage-122, F-5104 AC-52): the
 * alphabetical setting orders by the recorded strings, so the rows fall by the characters of what the store holds,
 * not by the characters of the forms the rows show.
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
  ['C:\\Users\\u\\proj', 'folder'],
  ['c:\\Users\\u\\lower', 'folder'],
  ['C:/Users/u/fwd', 'folder'],
  ['/C:/Users/u/uri-upper', 'folder'],
  ['/c:/Users/u/uri-lower', 'folder'],
  ['D:\\Data\\Beta', 'folder'],
  ['C:\\Users\\u\\ws.code-workspace', 'workspace'],
  ['C:\\', 'folder'],
  ['C:\\Users\\u\\trail\\', 'folder'],
  ['\\\\srv\\share\\unc', 'folder'],
];

/** The rows the view draws under the host, in order: each the label and the description the row shows. */
const FORMS: ReadonlyArray<readonly [label: string, description: string]> = [
  ['uri-upper', 'c:/Users/u/uri-upper'],
  ['uri-lower', 'c:/Users/u/uri-lower'],
  ['fwd', 'c:/Users/u/fwd'],
  ['', 'c:\\'],
  ['proj', 'c:\\Users\\u\\proj'],
  ['', 'c:\\Users\\u\\trail\\'],
  ['ws (Workspace)', 'c:\\Users\\u\\ws.code-workspace'],
  ['Beta', 'd:\\Data\\Beta'],
  ['unc', '/\\\\srv\\share\\unc'],
  ['lower', 'c:\\Users\\u\\lower'],
];

describe('the Windows-form entries under the alphabetical setting (card coverage-122, F-5104)', function () {
  this.timeout(300_000);

  it("F-5104 AC-52 (c2241-forms-order-part): the [linux-arm64] case — alphabetical orders BR-14's Windows-form entries by the recorded strings, not by the shown ones", async () => {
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
              entries: SEEDED.map(([recorded, kind]) => ({
                path: recorded,
                kind,
              })),
            },
          ],
        },
      },
    });
    const saved = readUserSettings();
    try {
      await userSettings({
        'remote-explorer.foldersSortOrder': 'alphabetical',
      });
      await inWindow(LOCAL, 'remoteTargets.focus');
      await inWindow(LOCAL, 'remote-explorer.refresh');
      await foldersSettled(
        LOCAL,
        FORMS_HOST,
        FORMS.map(([, description]) => description),
      );
      const forms = (await drawnRows(LOCAL))
        .filter(each => each.level === 3)
        .map(({label, description}) => [label, description]);
      deepStrictEqual(forms, FORMS);
    } finally {
      restoreUserSettings(saved);
    }
  });
});
