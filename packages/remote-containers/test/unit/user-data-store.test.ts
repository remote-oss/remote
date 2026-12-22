import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  newSlot,
  slotOf,
  storeRootOf,
  tildePath,
  writeMarker,
  type StoreFiles,
} from '../../src/authoring/user-data-store.ts';

/** The configs folder of the fake store, and a file below it, written as the client's path module writes them. */
const STORE_CONFIGS = path.join('/store', 'configs');

function stored(...segments: string[]): string {
  return path.join(STORE_CONFIGS, ...segments);
}

/** A store over a map of files; the folders are the first segments below the configs folder. */
function storeOf(initial: Readonly<Record<string, string>> = {}): {
  files: StoreFiles;
  written: Map<string, string>;
} {
  const written = new Map(Object.entries(initial));
  return {
    written,
    files: {
      folderNames: () =>
        Promise.resolve([
          ...new Set(
            [...written.keys()].map(file =>
              file
                .slice(STORE_CONFIGS.length + 1)
                .split(path.sep, 1)
                .join(''),
            ),
          ),
        ]),
      readText: file => Promise.resolve(written.get(file)),
    },
  };
}

const ROOT = storeRootOf('/store');

/** The marker of a slot that belongs to `folder`. */
function markerOf(folder: string): string {
  return `// Maintained by the Dev Container extension\n${JSON.stringify({rootFolder: folder})}\n`;
}

describe('the store of configurations outside the workspace (card containers-91)', () => {
  it('F-0302 AC-4: the root is the configs folder of the global storage, and a slot holds its configuration under .devcontainer', async () => {
    deepStrictEqual(
      [ROOT, await newSlot(ROOT, '/home/a/app', storeOf().files)],
      [
        STORE_CONFIGS,
        {
          name: 'app',
          folder: stored('app'),
          configFile: stored('app', '.devcontainer', 'devcontainer.json'),
        },
      ],
    );
  });

  it('F-0302 BR-4: the marker is the comment line, the folder as JSON and a newline, and a rewrite gives the same text', async () => {
    const store = storeOf();
    const slot = await newSlot(ROOT, '/home/a/app', store.files);
    function write(file: string, text: string): Promise<void> {
      store.written.set(file, text);
      return Promise.resolve();
    }
    await writeMarker(slot.folder, '/home/a/app', write);
    await writeMarker(slot.folder, '/home/a/app', write);
    deepStrictEqual(
      [...store.written],
      [
        [
          stored('app', '.devcontainer', '.devcontainer-internal.json'),
          '// Maintained by the Dev Container extension\n{"rootFolder":"/home/a/app"}\n',
        ],
      ],
    );
  });

  it('F-0302 BR-4: the slot of a folder is found by the folder its marker names, with the comment lines dropped', async () => {
    const store = storeOf({
      [stored('app', '.devcontainer', '.devcontainer-internal.json')]:
        markerOf('/home/a/app'),
      [stored('app-2', '.devcontainer', '.devcontainer-internal.json')]:
        markerOf('/home/b/app'),
    });
    deepStrictEqual(
      [
        (await slotOf(ROOT, '/home/b/app', store.files))?.name,
        await slotOf(ROOT, '/home/a/app/sub', store.files),
      ],
      ['app-2', undefined],
    );
  });

  it('F-0302 BR-4: a Windows folder finds its slot whatever the case and the separators its marker was written with, and a POSIX folder only exactly', async () => {
    const store = storeOf({
      [stored('proj', '.devcontainer', '.devcontainer-internal.json')]:
        markerOf('C:\\Users\\U\\Proj'),
      [stored('app', '.devcontainer', '.devcontainer-internal.json')]:
        markerOf('/home/a/App'),
    });
    deepStrictEqual(
      [
        (await slotOf(ROOT, 'c:\\Users\\u\\proj', store.files))?.name,
        (await slotOf(ROOT, 'c:/Users/u/proj', store.files))?.name,
        await slotOf(ROOT, 'c:\\Users\\u\\other', store.files),
        await slotOf(ROOT, '/home/a/app', store.files),
        (await slotOf(ROOT, '/home/a/App', store.files))?.name,
      ],
      ['proj', 'proj', undefined, undefined, 'app'],
    );
  });

  it('F-0302 BR-4: a slot whose marker is missing, is not JSON or names no folder belongs to no folder', async () => {
    const store = storeOf({
      [stored('none', 'x')]: '',
      [stored('bad', '.devcontainer', '.devcontainer-internal.json')]: '{',
      [stored('empty', '.devcontainer', '.devcontainer-internal.json')]: 'null',
      [stored('number', '.devcontainer', '.devcontainer-internal.json')]:
        '{"rootFolder":3}',
    });
    const found = await Promise.all(
      ['none', 'bad', 'empty', 'number'].map(folder =>
        slotOf(ROOT, `/home/a/${folder}`, store.files),
      ),
    );
    deepStrictEqual(found, [undefined, undefined, undefined, undefined]);
  });

  it('F-0801 AC-17: a name taken by another folder gives -2 and then -3, and the other slots are not changed', async () => {
    const store = storeOf({
      [stored('app', '.devcontainer', '.devcontainer-internal.json')]:
        markerOf('/home/a/app'),
    });
    const second = (await newSlot(ROOT, '/home/b/app', store.files)).name;
    store.written.set(
      stored('app-2', '.devcontainer', '.devcontainer-internal.json'),
      markerOf('/home/b/app'),
    );
    const third = (await newSlot(ROOT, '/home/c/app', store.files)).name;
    deepStrictEqual(
      [
        second,
        third,
        store.written.get(
          stored('app', '.devcontainer', '.devcontainer-internal.json'),
        ),
      ],
      ['app-2', 'app-3', markerOf('/home/a/app')],
    );
  });

  it('F-0302 AC-35: the home folder is written as ~ in a path below it, and a path elsewhere stays', () => {
    deepStrictEqual(
      [
        tildePath('/home/a/.config/x/devcontainer.json', '/home/a'),
        tildePath('/home/a', '/home/a'),
        tildePath('/home/ab/x', '/home/a'),
        tildePath('/opt/x', '/home/a'),
        tildePath('/home/a/..hidden/x', '/home/a'),
      ],
      [
        path.join('~', '.config', 'x', 'devcontainer.json'),
        '/home/a',
        '/home/ab/x',
        '/opt/x',
        path.join('~', '..hidden', 'x'),
      ],
    );
  });
});
