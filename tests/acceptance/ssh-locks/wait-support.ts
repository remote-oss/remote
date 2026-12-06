/**
 * @fileoverview What the rows that wait for a lock share (card #2821, #2824, F-2408): a window that holds the host lock
 * for good, the scripted answer that presses Retry in a window's failure dialog, and the reading of a window's progress
 * records around that dialog.
 */

import {
  appendScript,
  openWindow,
  recordLines,
  userSettings,
  variable,
  waitFor,
  type RecordLine,
} from '../windows/harness.ts';
import {dismissals} from '../windows/maintenance.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {withoutStaleLocks} from './install-support.ts';
import {lookAtHost} from './lock-listing.ts';

/** The attempt after which the host lock wait ends in the dialog. */
export const LAST_ATTEMPT = 30;

/** The retry stage as a progress record words it, with the attempt's number to be read out. */
const RETRY_STAGE = /Connect to VS Code Server - retry (\d+)$/u;

/** The scripted answer that presses Retry in the failure dialog of window `window`. */
export function retryAnswer(window: string) {
  return {
    surface: 'failureDialog',
    match: 'Could not establish connection',
    answer: {button: 'Retry'},
    window,
  } as const;
}

/**
 * Opens window `holder` on a fresh host with a download that never answers, in legacy mode, and returns once the host
 * holds a lock file: the lock stays held until the download is ended.
 */
export async function holdingTheHostLock(holder: string): Promise<void> {
  await withoutStaleLocks();
  await userSettings({
    ...PLATFORMS,
    'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_HTTP')}/hang/\${os}-\${arch}/\${commit}`,
    'remote.SSH.localServerDownload': 'off',
    'remote.SSH.useExecServer': false,
  });
  appendScript(dismissals(holder));
  const opening = openWindow('harness', holder);
  await waitFor(
    'the first window to hold the install lock',
    async () => (await lookAtHost()).locks.length > 0,
    120_000,
  );
  await opening;
}

/** The attempts of the retry stage that `records` hold, in order. */
export function retriesIn(records: readonly RecordLine[]): number[] {
  return records.flatMap(line => {
    const found = RETRY_STAGE.exec(line.question);
    return line.surface === 'progress' && found !== null
      ? [Number(found[1])]
      : [];
  });
}

/** The records of window `name` after its first failure dialog's record, and the attempts before it, in order. */
export function aroundDialog(name: string): {
  before: number[];
  after: number[];
  dialog: boolean;
} {
  const records = recordLines(undefined, name);
  const dialogAt = records.findIndex(line => line.surface === 'failureDialog');
  return dialogAt < 0
    ? {before: retriesIn(records), after: [], dialog: false}
    : {
        before: retriesIn(records.slice(0, dialogAt)),
        after: retriesIn(records.slice(dialogAt + 1)),
        dialog: true,
      };
}
