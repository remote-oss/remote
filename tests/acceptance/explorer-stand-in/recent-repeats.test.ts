/**
 * @fileoverview The repeats of one path under one host, as the view renders them (card coverage-122, F-5104 AC-20 and
 * AC-48): the stand-in companion answers the history with the repeats the real companion never sends, and the rows
 * read the view's own rows. The store never holds a repeat, so the repeats can only stand in the answer the explorer
 * receives; what the view then renders and what its remove action drops are the explorer's own.
 */

import {deepStrictEqual} from 'node:assert';
import {
  inWindow,
  readUserSettings,
  restoreUserSettings,
  setStandInModes,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {rowMenuAction} from '../windows/renderer.ts';
import {VIEW} from '../windows/explorer-rows.ts';
import {folderRowsOf, foldersSettled} from '../windows/explorer-folders.ts';

/** The launch's first window and the view it shows. */
const LOCAL = 'local';

/** The interface version the explorer speaks, which the stand-in's answers carry. */
const VERSION = {major: 1, minor: 0};

/** The remove action of a folder row's context menu. */
const REMOVE = 'Remove from Recent List';

describe('the repeats of one path under one host, as the view renders them (card coverage-122, F-5104)', function () {
  this.timeout(300_000);

  it('F-5104 AC-20 (c122-dupes): removing one copy of a path listed twice under a host removes every copy under it, and the same path under the other host stays', async () => {
    const shared = '/srv/dup/p';
    setStandInModes({
      'remote-internal.getConfiguredHostnames': {
        answer: {
          interfaceVersion: VERSION,
          hostnames: ['dup-host-one', 'dup-host-two'],
        },
      },
      'remote-internal.getSshFoldersHistory': {
        answer: {
          interfaceVersion: VERSION,
          hosts: [
            {
              hostKey: 'dup-host-one',
              entries: [
                {path: shared, kind: 'folder'},
                {path: shared, kind: 'folder'},
              ],
            },
            {
              hostKey: 'dup-host-two',
              entries: [{path: shared, kind: 'folder'}],
            },
          ],
        },
      },
      'remote-internal.deleteSshFolderFromHistory': {
        answer: {interfaceVersion: VERSION, changed: true},
      },
    });
    await inWindow(LOCAL, 'remoteTargets.focus');
    await inWindow(LOCAL, 'remote-explorer.refresh');
    await foldersSettled(LOCAL, 'dup-host-one', [shared, shared]);
    await foldersSettled(LOCAL, 'dup-host-two', [shared]);
    // The history answer stays as it is through the read, so the rows that go are the explorer's own drop.
    await rowMenuAction(LOCAL, VIEW, 'p', REMOVE, {index: 0, count: 3});
    await waitFor(
      'both copies of the path under the first host to go at once',
      async () => (await folderRowsOf(LOCAL, 'dup-host-one')).length === 0,
      30_000,
    );
    deepStrictEqual(
      [
        (await folderRowsOf(LOCAL, 'dup-host-one')).map(
          each => each.description,
        ),
        (await folderRowsOf(LOCAL, 'dup-host-two')).map(
          each => each.description,
        ),
      ],
      [[], [shared]],
    );
  });

  it('F-5104 AC-48 (c122-alphadupes): with the alphabetical order, three copies of one path stand next to each other at its sorted position', async () => {
    const saved = readUserSettings();
    const triple = '/srv/dup/b';
    try {
      setStandInModes({
        'remote-internal.getConfiguredHostnames': {
          answer: {interfaceVersion: VERSION, hostnames: ['dup-host']},
        },
        'remote-internal.getSshFoldersHistory': {
          answer: {
            interfaceVersion: VERSION,
            hosts: [
              {
                hostKey: 'dup-host',
                entries: [
                  {path: triple, kind: 'folder'},
                  {path: triple, kind: 'folder'},
                  {path: triple, kind: 'folder'},
                  {path: '/srv/dup/A', kind: 'folder'},
                  {path: '/srv/dup/a', kind: 'folder'},
                ],
              },
            ],
          },
        },
      });
      await userSettings({'remote-explorer.foldersSortOrder': 'alphabetical'});
      await inWindow(LOCAL, 'remoteTargets.focus');
      await inWindow(LOCAL, 'remote-explorer.refresh');
      await foldersSettled(LOCAL, 'dup-host', [
        '/srv/dup/A',
        '/srv/dup/a',
        triple,
        triple,
        triple,
      ]);
      deepStrictEqual(
        (await folderRowsOf(LOCAL, 'dup-host')).map(each => each.label),
        ['A', 'a', 'b', 'b', 'b'],
      );
    } finally {
      restoreUserSettings(saved);
    }
  });
});
