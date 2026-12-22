import {deepStrictEqual} from 'node:assert';
import {
  hostPathOf,
  hostPathOfFolder,
  POSIX_PATHS,
  WINDOWS_PATHS,
} from '../../src/host-path.ts';

describe("a host's paths", () => {
  it('a Windows host joins with a backslash, names a path by its last segment after either separator, and compares without case or separator', () => {
    deepStrictEqual(
      [
        WINDOWS_PATHS.join(
          'c:\\Users\\u\\proj',
          '.devcontainer',
          'devcontainer.json',
        ),
        [
          'c:\\Users\\u\\proj\\',
          'c:/Users/u/fwd',
          'c:\\Users\\u\\mix/sub',
          '\\',
        ].map(value => WINDOWS_PATHS.nameOf(value)),
        [
          ['c:\\Users\\u\\proj', 'C:\\Users\\U\\Proj'],
          ['c:\\Users\\u\\proj', 'c:/Users/u/proj'],
          ['c:\\Users\\u\\proj', 'c:\\Users\\u\\other'],
        ].map(([left = '', right = '']) => WINDOWS_PATHS.equal(left, right)),
      ],
      [
        'c:\\Users\\u\\proj\\.devcontainer\\devcontainer.json',
        ['proj', 'fwd', 'sub', '\\'],
        [true, true, false],
      ],
    );
  });

  it('a POSIX host joins and names at a slash only and compares exactly', () => {
    deepStrictEqual(
      [
        POSIX_PATHS.join('/home/u/proj', '.devcontainer', 'devcontainer.json'),
        ['/tmp/proj/', '/tmp/a\\b', 'c:\\Users\\u\\win', '/'].map(value =>
          POSIX_PATHS.nameOf(value),
        ),
        [
          ['/home/u/proj', '/home/u/proj'],
          ['/home/u/proj', '/home/u/Proj'],
        ].map(([left = '', right = '']) => POSIX_PATHS.equal(left, right)),
      ],
      [
        '/home/u/proj/.devcontainer/devcontainer.json',
        ['proj', 'a\\b', 'c:\\Users\\u\\win', '/'],
        [true, false],
      ],
    );
  });

  it('each host tells a separator and an absolute path by its own rule, and resolves against a base as it does', () => {
    deepStrictEqual(
      [
        ['tools\\dk.exe', 'tools/dk', 'docker'].map(value => [
          WINDOWS_PATHS.holdsSeparator(value),
          POSIX_PATHS.holdsSeparator(value),
        ]),
        ['C:\\x', 'C:/x', '\\x', '/x', 'x\\y'].map(value => [
          WINDOWS_PATHS.isAbsolute(value),
          POSIX_PATHS.isAbsolute(value),
        ]),
        WINDOWS_PATHS.resolve('c:\\w\\p', 'tools/dk.exe'),
        POSIX_PATHS.resolve('/w/p', 'tools/../dk'),
        [WINDOWS_PATHS.dirname('C:\\w\\p\\f'), WINDOWS_PATHS.dirname('C:\\')],
        [POSIX_PATHS.dirname('/w/p/f'), POSIX_PATHS.dirname('/')],
      ],
      [
        [
          [true, false],
          [true, true],
          [false, false],
        ],
        [
          [true, false],
          [true, false],
          [true, false],
          [true, true],
          [false, false],
        ],
        'c:\\w\\p\\tools\\dk.exe',
        '/w/p/dk',
        ['C:\\w\\p', 'C:\\'],
        ['/w/p', '/'],
      ],
    );
  });

  it("the UI's platform picks its paths, and a folder's form picks the paths of the host that holds it", () => {
    deepStrictEqual(
      [
        ['win32', 'linux', 'darwin'].map(platform => hostPathOf(platform)),
        [
          'c:\\Users\\u\\proj',
          'C:/Users/u/proj',
          '\\\\wsl.localhost\\Ubuntu\\home\\u',
          '/workspaces/proj',
          'relative\\name',
        ].map(folder => hostPathOfFolder(folder)),
      ],
      [
        [WINDOWS_PATHS, POSIX_PATHS, POSIX_PATHS],
        [WINDOWS_PATHS, WINDOWS_PATHS, WINDOWS_PATHS, POSIX_PATHS, POSIX_PATHS],
      ],
    );
  });

  it('F-0801 AC-4 (c3709-dirname-posix): a POSIX host takes a backslash for a letter of a name, and a Windows host for a separator', () => {
    deepStrictEqual(
      [
        POSIX_PATHS.dirname('/w/a\\b'),
        WINDOWS_PATHS.dirname('/w/a\\b'),
        POSIX_PATHS.dirname('/'),
      ],
      ['/w', '/w/a', '/'],
    );
  });
});
