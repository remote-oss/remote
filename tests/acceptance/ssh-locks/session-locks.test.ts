/**
 * @fileoverview The lock for the whole session (F-2408 AC-5 and AC-40): in flock mode the host lock exists while the
 * window is connected, in the install folder or, with `remote.SSH.lockfilesInTmp`, in `/tmp`, and it is gone a few seconds
 * after the window is closed in order. The rows install from the run's slow download source and look at the host with the
 * listing of `lock-listing.ts`.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  onHost,
  nextEmptyWindow,
  recordLines,
  startInWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {
  distinctLocks,
  connectingWith,
  INSTALL_LOCK,
  installedWith,
  TEMPORARY_LOCK,
} from './install-support.ts';
import {lookAtHost} from './lock-listing.ts';

/** Waits up to `milliseconds` for the host to hold no lock file, and tells which it held at the end. */
async function locksAfterWaiting(milliseconds: number): Promise<string[]> {
  let held: string[] = [];
  await waitFor(
    'the lock files to be gone',
    async () => {
      held = distinctLocks([await lookAtHost()]);
      return held.length === 0;
    },
    milliseconds,
  ).catch(() => undefined);
  return held;
}

/** The ids of the processes the host runs to download from the run's slow source. */
async function downloadsOnHost(): Promise<string[]> {
  // The bracket keeps the pattern from matching this shell's own command line.
  const listing = await onHost(
    'sh',
    '-c',
    "ps -eo pid=,args= | grep '[/]slow/' || true",
  );
  return listing
    .split('\n')
    .map(line => line.trim().split(' ')[0] ?? '')
    .filter(identifier => identifier !== '');
}

describe('the host lock for the whole session (card #2820, F-2408)', function () {
  this.timeout(600_000);

  after(async () => {
    await closeAllButLocal();
  });

  it('F-2304 AC-17 (c3843-close-download): after Close Remote Connection during a throttled server download on the host, the same download process still runs several seconds later, the window is now an empty local one, and the extension showed nothing', async () => {
    const name = 'c3843-close';
    await connectingWith(name, {}, async () => {
      await waitFor(
        'a download to run on the host',
        async () => (await downloadsOnHost()).length > 0,
        60_000,
      );
      const running = await downloadsOnHost();
      const closedAt = Date.now();
      const empty = await nextEmptyWindow(() =>
        startInWindow(name, 'workbench.action.remote.close'),
      );
      const local = await windowState(empty);
      await new Promise(resolve => setTimeout(resolve, 6000));
      const afterSix = await downloadsOnHost();
      await new Promise(resolve => setTimeout(resolve, 8000));
      const afterFourteen = await downloadsOnHost();
      deepStrictEqual(
        {
          downloads: [running, afterSix, afterFourteen].map(identifiers =>
            identifiers.join(' '),
          ),
          local: [local.remoteName, local.folders],
          // The closed window and the empty window that replaces it: nothing is shown in either.
          shown: [name, empty]
            .flatMap(window => recordLines(undefined, window))
            .filter(line => line.time >= closedAt)
            .map(line => line.surface),
        },
        {
          downloads: new Array<string>(3).fill(running.join(' ')),
          local: [null, []],
          shown: [],
        },
      );
    });
  });

  it('F-2408 AC-5 (c2820-lock-session): the lock file is still there once the window has connected, and is gone after the window is closed', async () => {
    await installedWith('c2820-session', {}, async install => {
      const connected = distinctLocks([install.after]);
      await closeWindow('c2820-session');
      deepStrictEqual(
        {connected, closed: await locksAfterWaiting(30_000)},
        {connected: [INSTALL_LOCK], closed: []},
      );
    });
  });

  it('F-2408 AC-40 (c2820-tmp-session): with lockfilesInTmp true the /tmp lock exists for the whole connected session and is gone a few seconds after the window is closed', async () => {
    await installedWith(
      'c2820-tmp-session',
      {'remote.SSH.lockfilesInTmp': true},
      async install => {
        const connected = distinctLocks([install.after]);
        await new Promise(resolve => setTimeout(resolve, 20_000));
        const later = distinctLocks([await lookAtHost()]);
        await closeWindow('c2820-tmp-session');
        deepStrictEqual(
          {connected, later, closed: await locksAfterWaiting(15_000)},
          {connected: [TEMPORARY_LOCK], later: [TEMPORARY_LOCK], closed: []},
        );
      },
    );
  });
});
