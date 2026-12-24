import {deepStrictEqual} from 'node:assert';
import {
  describeHostScriptRuns,
  describePlayedWindowsHost,
  describePosixClientPaths,
  describeWindowsClientRuns,
  HAS_CLI_PTY,
  HAS_PROCESS_GROUPS,
  HOST_SCRIPT_SUFFIX,
  IS_LINUX_CLIENT,
  KEEPS_MODES,
  launcherRunOf,
  PLAYED_WINDOWS_HOST_SUFFIX,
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
  describePlayedWindowsHost(
    'a played Windows host on a Windows client',
    () => undefined,
    'win32',
  );
  describePlayedWindowsHost(
    'a played Windows host on a Linux client',
    () => undefined,
    'linux',
  );
  describeWindowsClientRuns(
    'a real Windows host on a Windows client',
    () => undefined,
    'win32',
  );
  describeWindowsClientRuns(
    'a real Windows host on a macOS client',
    () => undefined,
    'darwin',
  );

  it('#4120, #5763: on a Windows client each POSIX helper skips its suite under its title and its own suffix and the Windows helper runs it as itself, and on Linux and macOS the reverse', function () {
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
        [
          `a played Windows host on a Windows client${PLAYED_WINDOWS_HOST_SUFFIX}`,
          'skipped',
        ],
        ['a played Windows host on a Linux client', 'runs'],
        ['a real Windows host on a Windows client', 'runs'],
        [
          `a real Windows host on a macOS client${WINDOWS_CLIENT_SUFFIX}`,
          'skipped',
        ],
      ],
    );
  });

  it('#4120, #5763: the suffixes name the reason and the ruling', () => {
    deepStrictEqual(
      [
        HOST_SCRIPT_SUFFIX,
        POSIX_CLIENT_PATH_SUFFIX,
        PLAYED_WINDOWS_HOST_SUFFIX,
        WINDOWS_CLIENT_SUFFIX,
      ],
      [
        ' [host script: POSIX clients only, #4120]',
        ' [POSIX client path, #4120]',
        ' [Windows host played on a POSIX client, #5763]',
        ' [Windows client only, #5763]',
      ],
    );
  });

  it('#5979: a launcher runs as itself where a script runs by its first line, and through sh on Windows', () => {
    deepStrictEqual(
      [launcherRunOf('/a b/l', 'linux'), launcherRunOf('C:\\a b\\l', 'win32')],
      [
        {program: '/a b/l', words: []},
        {program: 'sh', words: ['C:\\a b\\l']},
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
