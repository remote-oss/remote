import {deepStrictEqual} from 'node:assert';
import {
  enginePathOf,
  sharedBindOf,
} from '../tests/acceptance/windows/engine-bind.ts';

describe('the bind of a shared folder for a second engine (card #4509)', () => {
  it('#4509: a drive path is the path of the same folder in the WSL distro of the engine, with the drive letter in lower case and the separators forward', () => {
    deepStrictEqual(
      [
        enginePathOf(
          'C:\\Users\\runneradmin\\.cache\\remote-oss-acceptance\\c133env-1',
        ),
        enginePathOf('d:/work/shared'),
        enginePathOf('E:\\'),
      ],
      [
        '/mnt/c/Users/runneradmin/.cache/remote-oss-acceptance/c133env-1',
        '/mnt/d/work/shared',
        '/mnt/e/',
      ],
    );
  });

  it('#4509: a path that is not a drive path is its own engine path, and the bind names it on both sides', () => {
    deepStrictEqual(
      [
        enginePathOf('/home/runner/.cache/shared'),
        sharedBindOf('/home/runner/.cache/shared'),
        sharedBindOf('C:\\a\\b'),
      ],
      [
        '/home/runner/.cache/shared',
        '/home/runner/.cache/shared:/home/runner/.cache/shared',
        '/mnt/c/a/b:/mnt/c/a/b',
      ],
    );
  });
});
