import {deepStrictEqual} from 'node:assert';
import {
  FOLDER_HISTORY_FILE,
  type HistoryFiles,
  historyOf,
  historyStoreOf,
  listedFoldersOf,
  withFolderClosed,
  withFolderOpened,
  withFolderRemoved,
  withWindowFolders,
} from '../../src/attach/folder-history.ts';

describe('the folder history of attached containers (card containers-165, F-0901 BR-10)', () => {
  it('F-0901 AC-13 (c165-order): a folder opened is the most recent and the active one, and the others follow most recent first', () => {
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

  it('F-0901 AC-20 (c165-closed): a closed window leaves its folders in the order they had and none active, and the container with no record lists none', () => {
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

  it('F-0902 AC-10 (c165-remove): removing a folder keeps the others and the active one, drops the active mark of the removed, and drops the container with no folder left', () => {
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

  it('F-0902 AC-21 (c165-historyof): what is not well formed is dropped from a stored history', () => {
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

  it('F-0901 AC-20, F-0902 AC-21 (c165-window): a window with folders records them with its first as the active one, a window that opens another keeps the first as recent, and one with none leaves them with none active', () => {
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
  /** A disk of one file name to text, with the events of what is done to it, and a hook that runs before each read. */
  function disk(): {
    files: HistoryFiles;
    texts: Map<string, string>;
    events: string[];
    beforeRead: Array<() => void>;
  } {
    const texts = new Map<string, string>();
    const events: string[] = [];
    const beforeRead: Array<() => void> = [];
    let counter = 0;
    const files: HistoryFiles = {
      read: file => {
        beforeRead.shift()?.();
        return Promise.resolve(texts.get(file));
      },
      write: (file, text) => {
        events.push(`write ${file}`);
        texts.set(file, text);
        return Promise.resolve();
      },
      rename: (from, target) => {
        events.push(`rename ${from} ${target}`);
        const text = texts.get(from);
        if (text !== undefined) {
          texts.set(target, text);
          texts.delete(from);
        }
        return Promise.resolve();
      },
      unique: () => {
        counter += 1;
        return `n${String(counter)}`;
      },
    };
    return {files, texts, events, beforeRead};
  }

  const FILE = `/storage/${FOLDER_HISTORY_FILE}`;

  it('F-0902 AC-21 (c165-store): a change is written to a file of its own and renamed over the history, and a read gives it back', async () => {
    const {files, events} = disk();
    const store = historyStoreOf(files, FILE);
    await store.update(history => withFolderOpened(history, '/web', '/a'));
    deepStrictEqual(
      [events, await store.read()],
      [
        [`write ${FILE}.n1.tmp`, `rename ${FILE}.n1.tmp ${FILE}`],
        {'/web': {folders: ['/a'], active: '/a'}},
      ],
    );
  });

  it('F-0901 AC-20 (c165-store-fresh): a read gives the file as another window left it, and keeps no copy of what it read before', async () => {
    const {files, texts} = disk();
    const store = historyStoreOf(files, FILE);
    await store.update(history => withFolderOpened(history, '/web', '/a'));
    const first = await store.read();
    texts.set(FILE, JSON.stringify(withFolderOpened({}, '/db', '/c')));
    deepStrictEqual(
      [first, await store.read()],
      [
        {'/web': {folders: ['/a'], active: '/a'}},
        {'/db': {folders: ['/c'], active: '/c'}},
      ],
    );
  });

  it('F-0902 AC-21 (c165-store-merge): the file another window wrote between two changes is the one the second applies to', async () => {
    const {files, texts, beforeRead} = disk();
    const store = historyStoreOf(files, FILE);
    await store.update(history => withFolderOpened(history, '/web', '/a'));
    beforeRead.push(() => {
      texts.set(
        FILE,
        JSON.stringify(
          withFolderOpened(withFolderOpened({}, '/web', '/x'), '/web', '/y'),
        ),
      );
    });
    await store.update(history => withFolderOpened(history, '/web', '/b'));
    deepStrictEqual(listedFoldersOf(await store.read(), '/web'), [
      '/b',
      '/y',
      '/x',
    ]);
  });

  it('F-0902 AC-21 (c165-store-empty): a file that is missing, not JSON or not a history reads as an empty one', async () => {
    const {files, texts} = disk();
    const store = historyStoreOf(files, FILE);
    const missing = await store.read();
    texts.set(FILE, 'not json');
    const broken = await store.read();
    texts.set(FILE, '[1, 2]');
    deepStrictEqual([missing, broken, await store.read()], [{}, {}, {}]);
  });

  it('F-0902 AC-21 (c165-store-same): a change that leaves the history as it was writes nothing, and changes made together run one after the other', async () => {
    const {files, events} = disk();
    const store = historyStoreOf(files, FILE);
    await store.update(history => history);
    const none = [...events];
    await Promise.all([
      store.update(history => withFolderOpened(history, '/web', '/a')),
      store.update(history => withFolderOpened(history, '/web', '/b')),
    ]);
    deepStrictEqual(
      [none, listedFoldersOf(await store.read(), '/web')],
      [[], ['/b', '/a']],
    );
  });
});
