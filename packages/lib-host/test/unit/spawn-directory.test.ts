import {deepStrictEqual} from 'node:assert';
import {hasTrimmedSegment, spawnDirectoryOf} from '../../src/index.ts';

describe('the working directory of a spawn (card #4617)', () => {
  it('#4617: a folder that ends in a dot on Windows is moved to the temporary folder', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w\\f412end.', 'win32', 'T'), {
      cwd: 'T',
    });
  });

  it('#4617: a folder that ends in a space on Windows is moved to the temporary folder', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w\\f412end ', 'win32', 'T'), {
      cwd: 'T',
    });
  });

  it('#4617: a dotted middle segment on Windows is moved to the temporary folder', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w.\\sub', 'win32', 'T'), {cwd: 'T'});
  });

  it('#4617: an ordinary folder on Windows is not moved', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w\\f412end', 'win32', 'T'), {});
  });

  it('#4617: a dot inside a segment on Windows is not moved', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w\\a.b', 'win32', 'T'), {});
  });

  it('#4617: the current and parent segments on Windows are not moved', () => {
    deepStrictEqual(spawnDirectoryOf('C:\\w\\.\\x\\..\\y', 'win32', 'T'), {});
  });

  it('#4617: a trailing dot on Linux is not moved', () => {
    deepStrictEqual(spawnDirectoryOf('/w/f412end.', 'linux', 'T'), {});
  });

  it('#4617: a trailing dot on macOS is not moved', () => {
    deepStrictEqual(spawnDirectoryOf('/w/f412end.', 'darwin', 'T'), {});
  });

  it('#4652: a path of 258 characters with no trimmed segment on Windows is not moved', () => {
    deepStrictEqual(
      spawnDirectoryOf(`C:\\${'a'.repeat(255)}`, 'win32', 'T'),
      {},
    );
  });

  it('#4652: a path of 259 characters on Windows is moved to the temporary folder', () => {
    deepStrictEqual(spawnDirectoryOf(`C:\\${'a'.repeat(256)}`, 'win32', 'T'), {
      cwd: 'T',
    });
  });

  it('#4652: a path of 300 characters on Linux is not moved', () => {
    deepStrictEqual(spawnDirectoryOf(`/${'a'.repeat(299)}`, 'linux', 'T'), {});
  });

  it('#4652: a segment ending in a dot is a trimmed segment', () => {
    deepStrictEqual(hasTrimmedSegment('C:\\w\\f412end.'), true);
  });

  it('#4652: a dot inside a segment is not a trimmed segment', () => {
    deepStrictEqual(hasTrimmedSegment('C:\\w\\a.b'), false);
  });
});
