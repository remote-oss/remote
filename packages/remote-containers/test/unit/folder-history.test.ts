import {deepStrictEqual} from 'node:assert';
import {
  FOLDER_HISTORY_KEY,
  historyOf,
  listedFoldersOf,
  recordableFoldersOf,
  storedHistoryOf,
  updateStoredHistory,
  withFolderClosed,
  withFolderOpened,
  withFolderRemoved,
  withWindowFolders,
} from '../../src/attach/folder-history.ts';

import {mementoOf} from './memento.fixture.ts';

describe('the folder history of attached containers (card containers-165, F-0901 BR-10)', () => {
  it('F-0901 AC-13 (c165-order-part): a folder opened is the most recent and the active one, and the others follow most recent first', () => {
    const opened = ['/a', '/b', '/c'].reduce(
      (history, folder) => withFolderOpened(history, '/web', folder),
      {},
    );
    const again = withFolderOpened(opened, '/web', '/a');
    deepStrictEqual(
      [
        listedFoldersOf(opened, '/web'),
        listedFoldersOf(again, '/web'),
        again['/web']?.folders,
      ],
      [
        ['/c', '/b', '/a'],
        ['/a', '/c', '/b'],
        ['/a', '/c', '/b'],
      ],
    );
  });

  it('F-0901 AC-13 (c165-active-listed-part): the active folder is listed first and the others keep their order, whichever place the active one has among them', () => {
    deepStrictEqual(
      listedFoldersOf(
        {'/web': {folders: ['/a', '/b', '/c'], active: '/c'}},
        '/web',
      ),
      ['/c', '/a', '/b'],
    );
  });

  it('F-0901 AC-59 (c3894-original-kept-part): the original folder is stored beside the folders, survives a window closing, a folder opening and a folder being removed, and is dropped with the last folder', () => {
    const opened = withWindowFolders({}, '/db', ['/work/sub'], '/work');
    const closed = withFolderClosed(opened, '/db');
    const more = withFolderOpened(closed, '/db', '/work/sub2');
    const removed = withFolderRemoved(more, '/db', '/work/sub2');
    deepStrictEqual(
      [
        opened['/db']?.original,
        closed['/db']?.original,
        more['/db']?.original,
        removed['/db']?.original,
        withFolderRemoved(removed, '/db', '/work/sub')['/db'],
        historyOf(JSON.parse(JSON.stringify(opened)))['/db']?.original,
        historyOf({'/db': {folders: ['/a'], original: 5}})['/db']?.original,
      ],
      ['/work', '/work', '/work', '/work', undefined, '/work', undefined],
    );
  });

  it('F-0901 AC-18 (c3894-single-folder-part): only a window of one folder and no workspace file records, without the original folder', () => {
    deepStrictEqual(
      [
        recordableFoldersOf(['/work/sub'], false, '/work'),
        recordableFoldersOf(['/work'], false, '/work'),
        recordableFoldersOf(['/work/sub'], true, '/work'),
        recordableFoldersOf(['/work', '/work/sub'], false, '/work'),
        recordableFoldersOf([], false, '/work'),
      ],
      [['/work/sub'], [], undefined, undefined, undefined],
    );
  });

  it('F-0901 AC-20 (c165-closed-part): a closed window leaves its folders in the order they had and none active, and the container with no record lists none', () => {
    const opened = withFolderOpened(
      withFolderOpened({}, '/web', '/a'),
      '/web',
      '/b',
    );
    const closed = withFolderClosed(opened, '/web');
    deepStrictEqual(
      [
        closed['/web'],
        listedFoldersOf(closed, '/web'),
        listedFoldersOf(closed, '/db'),
        withFolderClosed(closed, '/db'),
      ],
      [{folders: ['/b', '/a'], active: undefined}, ['/b', '/a'], [], closed],
    );
  });

  it('F-0902 AC-10 (c165-remove-part): removing a folder keeps the others and the active one, drops the active mark of the removed, and drops the container with no folder left', () => {
    const opened = withFolderOpened(
      withFolderOpened({}, '/web', '/a'),
      '/web',
      '/b',
    );
    const recent = withFolderRemoved(opened, '/web', '/a');
    const active = withFolderRemoved(opened, '/web', '/b');
    deepStrictEqual(
      [
        recent['/web'],
        active['/web'],
        withFolderRemoved(recent, '/web', '/b'),
        withFolderRemoved(opened, '/db', '/a'),
      ],
      [
        {folders: ['/b'], active: '/b'},
        {folders: ['/a'], active: undefined},
        {},
        opened,
      ],
    );
  });

  it('F-0902 AC-21 (c165-historyof-part): what is not well formed is dropped from a stored history', () => {
    deepStrictEqual(
      [
        historyOf(undefined),
        historyOf([]),
        historyOf({
          '/ok': {folders: ['/a', '/a', 7, ''], active: '/gone'},
          '/empty': {folders: []},
          '/text': 'x',
          '/list': {folders: 'x'},
        }),
      ],
      [{}, {}, {'/ok': {folders: ['/a'], active: undefined}}],
    );
  });

  it('F-0901 AC-20, F-0902 AC-21 (c165-window-part): a window with folders records them with its first as the active one, a window that opens another keeps the first as recent, and one with none leaves them with none active', () => {
    const first = withWindowFolders({}, '/web', ['/work/a', '/work/b']);
    const second = withWindowFolders(first, '/web', ['/work/c']);
    const none = withWindowFolders(second, '/web', []);
    deepStrictEqual(
      [
        first['/web'],
        listedFoldersOf(second, '/web'),
        second['/web']?.active,
        none['/web'],
        withWindowFolders({}, '/db', []),
      ],
      [
        {folders: ['/work/a', '/work/b'], active: '/work/a'},
        ['/work/c', '/work/a', '/work/b'],
        '/work/c',
        {folders: ['/work/c', '/work/a', '/work/b'], active: undefined},
        {},
      ],
    );
  });
  it('F-0902 AC-21 (c165-stored-part): the history is kept in the profile under the extension’s key, read back, and a change that leaves it as it was writes nothing', async () => {
    const memento = mementoOf();
    await updateStoredHistory(memento, history =>
      withFolderOpened(history, '/web', '/a'),
    );
    const written = [...memento.writes];
    await updateStoredHistory(memento, history => history);
    deepStrictEqual(
      [
        storedHistoryOf(memento),
        memento.get(FOLDER_HISTORY_KEY),
        written.length,
        memento.writes.length,
        storedHistoryOf(mementoOf()),
      ],
      [
        {'/web': {folders: ['/a'], active: '/a'}},
        {'/web': {folders: ['/a'], active: '/a'}},
        1,
        1,
        {},
      ],
    );
  });
});
