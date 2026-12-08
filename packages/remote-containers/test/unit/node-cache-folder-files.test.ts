import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NODE_CACHE_FOLDER_FILES} from '../../src/connect/client-cache-folder.ts';

/** Whether the client's file system keeps POSIX modes; Windows expresses access as access lists instead. */
const KEEPS_MODES = process.platform !== 'win32';

describe('the cache folder on files of this machine (card #4140)', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'cache-folder-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('#4140 (b9f3c08): a folder is made with mode 700 and inspected, a file is no folder and a missing path is none', () => {
    const made = path.join(folder, 'one', 'two');
    NODE_CACHE_FOLDER_FILES.makeFolder(made);
    NODE_CACHE_FOLDER_FILES.makeFolder(made);
    const file = path.join(folder, 'file');
    writeFileSync(file, 'x');
    const found = NODE_CACHE_FOLDER_FILES.inspect(made);
    deepStrictEqual(
      [
        KEEPS_MODES ? statSync(made).mode & 0o777 : 0o700,
        found?.isFolder,
        KEEPS_MODES ? found?.owner === process.getuid?.() : true,
        NODE_CACHE_FOLDER_FILES.inspect(file)?.isFolder,
        NODE_CACHE_FOLDER_FILES.inspect(path.join(folder, 'none')),
      ],
      [0o700, true, true, false, undefined],
    );
  });

  it('#4140 (b9f3c08): a unique folder is new and named by the prefix', () => {
    const prefix = path.join(folder, 'cache-');
    const made = NODE_CACHE_FOLDER_FILES.makeUniqueFolder(prefix);
    deepStrictEqual(
      [made.startsWith(prefix), statSync(made).isDirectory()],
      [true, true],
    );
  });

  it('#4140 (b9f3c08): a link to a folder of the user is no folder, whatever it points at', () => {
    const target = path.join(folder, 'target');
    mkdirSync(target, {mode: 0o700});
    const link = path.join(folder, 'link');
    symlinkSync(target, link, 'junction');
    deepStrictEqual(NODE_CACHE_FOLDER_FILES.inspect(link)?.isFolder, false);
  });
});
