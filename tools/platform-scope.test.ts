import {deepStrictEqual} from 'node:assert';
import {
  describeHostScriptRuns,
  describePosixClientPaths,
  describeWindowsClientOnly,
  HAS_CLI_PTY,
  HAS_PROCESS_GROUPS,
  HOST_SCRIPT_SUFFIX,
  IS_LINUX_CLIENT,
  KEEPS_MODES,
  POSIX_CLIENT_PATH_SUFFIX,
  WINDOWS_CLIENT_SUFFIX,
  whereModesAreKept,
} from './platform-scope.ts';

describe('the platform scope of the unit rows (card #4121)', () => {
  describeHostScriptRuns(
    'a host script on a Windows client',
    () => undefined,
    'win32',
  );
  describeHostScriptRuns(
    'a host script on a Linux client',
    () => undefined,
    'linux',
  );
  describePosixClientPaths(
    'a POSIX client path on a Windows client',
    () => undefined,
    'win32',
  );
  describePosixClientPaths(
    'a POSIX client path on a macOS client',
    () => undefined,
    'darwin',
  );

  describeWindowsClientOnly(
    'a Windows criterion on a Windows client',
    () => undefined,
    'win32',
  );
  describeWindowsClientOnly(
    'a Windows criterion on a Linux client',
    () => undefined,
    'linux',
  );

  it('F-2102 BR-14: the Windows-only helper runs its suite on a Windows client and skips it elsewhere under its suffix', function () {
    deepStrictEqual(
      this.test?.parent?.suites
        .filter(suite => suite.title.startsWith('a Windows criterion'))
        .map(suite => [suite.title, suite.isPending() ? 'skipped' : 'runs']),
      [
        ['a Windows criterion on a Windows client', 'runs'],
        [
          `a Windows criterion on a Linux client${WINDOWS_CLIENT_SUFFIX}`,
          'skipped',
        ],
      ],
    );
  });

  it('#4120: on a Windows client each helper skips its suite under its title and its own suffix, and on Linux and macOS the suite runs as itself', function () {
    deepStrictEqual(
      this.test?.parent?.suites.map(suite => [
        suite.title,
        suite.isPending() ? 'skipped' : 'runs',
      ]),
      [
        [`a host script on a Windows client${HOST_SCRIPT_SUFFIX}`, 'skipped'],
        ['a host script on a Linux client', 'runs'],
        [
          `a POSIX client path on a Windows client${POSIX_CLIENT_PATH_SUFFIX}`,
          'skipped',
        ],
        ['a POSIX client path on a macOS client', 'runs'],
        ['a Windows criterion on a Windows client', 'runs'],
        [
          `a Windows criterion on a Linux client${WINDOWS_CLIENT_SUFFIX}`,
          'skipped',
        ],
      ],
    );
  });

  it('#4120: the suffixes name the reason and the ruling', () => {
    deepStrictEqual(
      [HOST_SCRIPT_SUFFIX, POSIX_CLIENT_PATH_SUFFIX],
      [
        ' [host script: POSIX clients only, #4120]',
        ' [POSIX client path, #4120]',
      ],
    );
  });

  it('#4120: a mode cell is its value where modes are kept and undefined where they are not, and the facts are those of this client', () => {
    deepStrictEqual(
      [
        whereModesAreKept('700', true),
        whereModesAreKept('700', false),
        whereModesAreKept(0o600),
        KEEPS_MODES,
        HAS_PROCESS_GROUPS,
        HAS_CLI_PTY,
        IS_LINUX_CLIENT,
      ],
      [
        '700',
        undefined,
        KEEPS_MODES ? 0o600 : undefined,
        process.platform !== 'win32',
        process.platform !== 'win32',
        process.platform === 'linux' || process.platform === 'darwin',
        process.platform === 'linux',
      ],
    );
  });
});
