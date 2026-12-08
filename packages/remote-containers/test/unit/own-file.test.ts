import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isOwnPlainFile, nodeOwnFile} from '../../src/connect/own-file.ts';

/** Whether the client's file system keeps POSIX modes; Windows expresses access as access lists instead. */
const KEEPS_MODES = process.platform !== 'win32';

describe('a client file that is the user’s own to use (card #4140)', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'own-file-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('#4140 (b9f3c08): a regular file of the user that the group and the others cannot write passes, any other does not', () => {
    const own = {isFile: true, owner: 1000, mode: 0o644};
    deepStrictEqual(
      [
        isOwnPlainFile(own, 1000),
        isOwnPlainFile({...own, mode: 0o600}, 1000),
        isOwnPlainFile({...own, owner: 1001}, 1000),
        isOwnPlainFile({...own, mode: 0o664}, 1000),
        isOwnPlainFile({...own, mode: 0o646}, 1000),
        isOwnPlainFile({...own, isFile: false}, 1000),
        isOwnPlainFile(undefined, 1000),
      ],
      [true, true, false, false, false, false, false],
    );
  });

  it('#4140 (b9f3c08): on Windows, and where the machine has no user number, every file passes', async () => {
    deepStrictEqual(
      [
        await nodeOwnFile('win32', 1000)('C:\\any'),
        await nodeOwnFile('linux', undefined)('/any'),
      ],
      [true, true],
    );
  });

  it('#4140 (b9f3c08): on files of this machine a file of this user passes, and a file others can write, a folder and a missing path do not', async () => {
    const check = nodeOwnFile('linux', process.getuid?.());
    const plain = path.join(folder, 'plain');
    writeFileSync(plain, 'x');
    chmodSync(plain, 0o644);
    const writable = path.join(folder, 'writable');
    writeFileSync(writable, 'x');
    chmodSync(writable, 0o666);
    const inner = path.join(folder, 'folder');
    mkdirSync(inner);
    const checked = await Promise.all(
      [plain, writable, inner, path.join(folder, 'none')].map(check),
    );
    deepStrictEqual(
      checked,
      KEEPS_MODES ? [true, false, false, false] : [true, true, true, true],
    );
  });

  it('#4140 (b9f3c08): a link to a file of the user does not pass, whatever it points at', async () => {
    const plain = path.join(folder, 'plain');
    writeFileSync(plain, 'x');
    chmodSync(plain, 0o644);
    const link = path.join(folder, 'link');
    symlinkSync(plain, link);
    deepStrictEqual(
      await nodeOwnFile('linux', process.getuid?.())(link),
      !KEEPS_MODES,
    );
  });
});
