import {deepStrictEqual} from 'node:assert';
import {discoverConfigurations} from '../../src/config/discovery.ts';
import {
  editorListing,
  type EditorFileSystem,
  kindOfFileType,
} from '../../src/config/editor-config-files.ts';

const FILE = 1;
const DIRECTORY = 2;
const LINK = 64;

/** An editor file system over folders given by path, with the `FileType` flags of their entries. */
function systemOf(
  folders: Record<string, ReadonlyArray<readonly [string, number]>>,
): EditorFileSystem {
  return {
    readDirectory: path => {
      const entries = folders[path];
      return entries === undefined
        ? Promise.reject(new Error(`no folder ${path}`))
        : Promise.resolve(entries);
    },
  };
}

describe('the configuration files of a host’s folder, through the editor’s file system (card #3015)', () => {
  it('F-0402 AC-16: a file, a folder and a link to either are what they are, anything else is other', () => {
    deepStrictEqual(
      [FILE, DIRECTORY, FILE + LINK, DIRECTORY + LINK, LINK, 0].map(
        kindOfFileType,
      ),
      ['file', 'folder', 'file', 'folder', 'other', 'other'],
    );
  });

  it('F-0402 AC-16: a folder that cannot be listed has no entries', async () => {
    deepStrictEqual(await editorListing(systemOf({})).list('/home/h/p'), []);
  });

  it('F-0402 AC-16: discovery over the host finds the dotfile, the main file and a file in a subfolder, in the picker’s order', async () => {
    const files = editorListing(
      systemOf({
        '/home/h/p': [
          ['.devcontainer.json', FILE],
          ['.devcontainer', DIRECTORY],
          ['src', DIRECTORY],
        ],
        '/home/h/p/.devcontainer': [
          ['devcontainer.json', FILE],
          ['b', DIRECTORY + LINK],
          ['notes.txt', FILE],
        ],
        '/home/h/p/.devcontainer/b': [['devcontainer.json', FILE]],
      }),
    );
    deepStrictEqual(
      (
        await discoverConfigurations('/home/h/p', files, (left, right) =>
          left.localeCompare(right),
        )
      ).map(each => each.relative),
      [
        '.devcontainer.json',
        '.devcontainer/devcontainer.json',
        '.devcontainer/b/devcontainer.json',
      ],
    );
  });

  it('F-0402 AC-16: a host folder with no configuration, or no .devcontainer folder, has none', async () => {
    const files = editorListing(
      systemOf({
        '/home/h/p': [['src', DIRECTORY]],
        '/home/h/q': [['.devcontainer', FILE]],
      }),
    );
    deepStrictEqual(
      [
        await discoverConfigurations('/home/h/p', files, () => 0),
        await discoverConfigurations('/home/h/q', files, () => 0),
        await discoverConfigurations('/home/h/missing', files, () => 0),
      ],
      [[], [], []],
    );
  });
});
