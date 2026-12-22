import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {mkdirSync, realpathSync, rmSync, symlinkSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  editorFolderOf,
  folderHashOf,
  harnessFolderOf,
} from '../tests/acceptance/windows/editor-folder.ts';

describe('a folder as the editor names it in a container label (card #2511)', () => {
  it('#2511: a drive path gets a lower-case letter, with either slash, and any other path is unchanged', () => {
    deepStrictEqual(
      [
        editorFolderOf('C:\\Users\\RUNNER~1\\Temp\\c202-continue'),
        editorFolderOf('D:/work/run'),
        editorFolderOf('/home/runner/work/run'),
        editorFolderOf('run\\folder'),
      ],
      [
        'c:\\Users\\RUNNER~1\\Temp\\c202-continue',
        'd:/work/run',
        '/home/runner/work/run',
        'run\\folder',
      ],
    );
  });
});

describe('the hash in the tag of the image the CLI builds (#4576)', () => {
  /** The sha256 of `text`. */
  function sha256Of(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }

  it('#4576: a drive path hashes as its lower-case form, with either slash, and any other path as itself', () => {
    deepStrictEqual(
      [
        folderHashOf('C:\\Users\\RUNNER~1\\Temp\\gate-both'),
        folderHashOf('D:/work/run'),
        folderHashOf('/home/runner/work/run'),
      ],
      [
        sha256Of('c:\\Users\\RUNNER~1\\Temp\\gate-both'),
        sha256Of('d:/work/run'),
        sha256Of('/home/runner/work/run'),
      ],
    );
  });
});

describe('a file as the harness writes it (#2828)', () => {
  it('#2828: a drive path gets an upper-case letter and any other path is unchanged', () => {
    deepStrictEqual(
      [
        harnessFolderOf('c:\\Users\\RUNNER~1\\Temp\\f.json'),
        harnessFolderOf('/home/runner/f.json'),
      ],
      ['C:\\Users\\RUNNER~1\\Temp\\f.json', '/home/runner/f.json'],
    );
  });
});

describe('a path under a run base the editor reaches through a link (#3500)', () => {
  it("#3500: a file the editor reports under the run base's real path comes back under the run base itself", () => {
    const realTarget = path.join(
      os.tmpdir(),
      `harness-real-${String(process.pid)}`,
    );
    const base = path.join(os.tmpdir(), `harness-base-${String(process.pid)}`);
    mkdirSync(realTarget);
    symlinkSync(realTarget, base);
    const realBase = realpathSync(base);
    try {
      deepStrictEqual(
        [
          harnessFolderOf(path.join(realBase, 'file.txt'), base),
          harnessFolderOf(path.join(os.tmpdir(), 'other.txt'), base),
        ],
        [path.join(base, 'file.txt'), path.join(os.tmpdir(), 'other.txt')],
      );
    } finally {
      rmSync(base);
      rmSync(realTarget, {recursive: true});
    }
  });
});
