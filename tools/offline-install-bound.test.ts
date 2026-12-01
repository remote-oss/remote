import {deepStrictEqual} from 'node:assert';
import {
  OFFLINE_INSTALL_WAIT_MILLISECONDS,
  offlineInstallLine,
  offlineInstallMilliseconds,
} from '../tests/acceptance/windows/offline-install-bound.ts';

describe('the offline install of F-0505 AC-21 (card #3517)', () => {
  it('#3517: the install may take 80 s on macOS, where the row was measured, and 10 s on Linux and Windows', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        offlineInstallMilliseconds(platform),
      ),
      [10_000, 80_000, 10_000],
    );
  });

  it('#3517: the row waits 120 s for the extension to appear, above the largest bound, so that a hang of minutes still fails', () => {
    deepStrictEqual(OFFLINE_INSTALL_WAIT_MILLISECONDS, 120_000);
  });

  it('#3517: the row prints its time on every platform, and on macOS the bound and the issue that records the limit', () => {
    deepStrictEqual(
      [
        offlineInstallLine(6.2, 'linux'),
        offlineInstallLine(44.3, 'darwin'),
        offlineInstallLine(6.2, 'win32'),
      ],
      [
        'F-0505 AC-21: the offline extension was installed 6.2 s after the window connected',
        'F-0505 AC-21: the offline extension was installed 44.3 s after the window connected; on macOS the bound is 80 s and the limit is recorded in issue #3550',
        'F-0505 AC-21: the offline extension was installed 6.2 s after the window connected',
      ],
    );
  });
});
