/**
 * @fileoverview "Retry" in the failure dialog of an install that fails with the host's download off (F-2403 AC-14): the
 * window reloads and the whole connect, the download included, is attempted again, so the dialog comes a second time and
 * the download host sees the request twice. The window that runs the rows is the editor's own: the reload takes an
 * in-window runner with it, so these rows read the record from outside.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  appendScript,
  closeWindow,
  onHost,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dismissals, freshHost} from '../windows/maintenance.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';

/** The buttons of the failure dialog of an install that failed, as the record lists them: the primary one first. */
const BUTTONS = ['Close Remote', 'Retry', 'More Actions...'];

/** The data folder of the harness account's server. */
const DATA_FOLDER = '/home/harness/.vscodium-server-insiders';

/** The lines of the download host's log that name a path starting `prefix`, since the log's `mark`th line. */
function requestsTo(prefix: string, mark: number): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .slice(mark)
    .filter(line => line.includes(` ${prefix}`));
}

/** How many requests the download host's log holds now. */
function logLines(): number {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '').length;
}

/**
 * Connects a window `name` to a fresh host with the download off and the source `source`, answers the failure dialog
 * with Retry once and then dismisses it, and gives the dialogs it showed and the requests the source got.
 */
async function retriedOnce(
  name: string,
  source: string,
  prepare: () => Promise<void> = () => Promise.resolve(),
): Promise<{
  dialogs: Array<{question: string; buttons: string[]}>;
  requests: number;
}> {
  const saved = readUserSettings();
  try {
    await freshHost();
    await prepare();
    await userSettings({
      ...PLATFORMS,
      'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_HTTP')}/${source}/\${os}-\${arch}/\${commit}`,
      'remote.SSH.localServerDownload': 'off',
    });
    const mark = logLines();
    appendScript([
      {
        surface: 'failureDialog',
        match: 'Could not establish connection',
        answer: {button: 'Retry'},
        window: name,
      },
      ...dismissals(name),
    ]);
    await openWindow('harness', name);
    await waitFor(
      `${name} to show its failure dialog twice`,
      () => recordLines('failureDialog', name).length >= 2,
      120_000,
    );
    // A third dialog would be a second Retry, which the script does not give.
    await new Promise(resolve => setTimeout(resolve, 3000));
    return {
      dialogs: recordLines('failureDialog', name).map(line => ({
        question: line.question,
        buttons: line.buttons ?? [],
      })),
      requests: requestsTo(`/${source}/`, mark).length,
    };
  } finally {
    await closeWindow(name).catch(() => undefined);
    restoreUserSettings(saved);
  }
}

describe('Retry in the failure dialog of an install (card #3868)', function () {
  this.timeout(300_000);

  it('F-2403 AC-14 (c3868-retry-download): after Retry on the dialog of a failed download the window reloads and the connect, with its download, is made again: the dialog shows a second time and the source sees two requests', async () => {
    const question =
      'Could not establish connection to "harness": Downloading VS Code Server failed. Please try again later.';
    deepStrictEqual(await retriedOnce('c3868-retry-download', 'busy'), {
      dialogs: [
        {question, buttons: BUTTONS},
        {question, buttons: BUTTONS},
      ],
      requests: 2,
    });
  });

  it('F-2403 AC-12, AC-14 (c3868-retry-space): after Retry on the dialog of an install that ran out of room the window reloads and the connect, with its download and unpack, is made again: the dialog shows a second time and the source sees two requests', async () => {
    const question =
      'Could not establish connection to "harness": Failed to install the VS Code Server.';
    try {
      // The data folder is on the host's small filesystem, which holds the archive and not what it unpacks to.
      const result = await retriedOnce('c3868-retry-space', 'ok', async () => {
        await onHost(
          'sh',
          '-c',
          `rm -rf '${DATA_FOLDER}' /mnt/small/data; mkdir -p /mnt/small/data && ln -s /mnt/small/data '${DATA_FOLDER}'`,
        );
      });
      deepStrictEqual(result, {
        dialogs: [
          {question, buttons: BUTTONS},
          {question, buttons: BUTTONS},
        ],
        requests: 2,
      });
    } finally {
      await onHost('sh', '-c', `rm -rf '${DATA_FOLDER}' /mnt/small/data; true`);
    }
  });
});
