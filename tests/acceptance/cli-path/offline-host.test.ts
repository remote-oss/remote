/**
 * @fileoverview A connect over the editor's command-line program to a host that can fetch nothing (card #4082, F-3902
 * AC-25): the program's first `serve` waits on its own download of the server and says nothing, so the window gives the
 * download up when it makes no progress, and ends in F-2601's dialog with the download reason, the setup notification
 * closed first.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  connectedWithin,
  onHostAs,
  openWindow,
  recordLines,
  waitFor,
} from '../windows/harness.ts';
import {
  closeAllButLocal,
  DATA_FOLDER,
  dismissals,
  freshHost,
  INSTALL_MILLISECONDS,
} from '../windows/maintenance.ts';

/** How long the failure may take to show: the bound of the stalled download, and the connect around it. */
const FAILURE_MILLISECONDS = 300_000;

/** The rule that rejects every new outgoing connection of the host but those to its loopback and the private range that holds the client. */
const REJECT_OUTGOING = '-p tcp --syn ! -o lo ! -d 172.16.0.0/12 -j REJECT';

/** Removes the server the program keeps on the host, with the program itself left in place. */
async function noServerFolder(): Promise<void> {
  await onHostAs(
    'harness',
    'sh',
    '-c',
    `pkill -f '${DATA_FOLDER.replace('/.', '/[.]')}/servers' || true; rm -rf '${DATA_FOLDER}'/cli/servers`,
  );
}

describe('a connect to a host that can fetch nothing, over the CLI (card #4082)', function () {
  this.timeout(900_000);

  after(async () => {
    await onHostAs(
      'root',
      'sh',
      '-c',
      `iptables -D OUTPUT ${REJECT_OUTGOING}`,
    ).catch(() => undefined);
  });

  it('F-3902 AC-25 (c4082-offline): the connect ends in the failure dialog with the download reason, and the setup notification ended before it', async () => {
    await freshHost();
    const first = 'c4082-online';
    await openWindow('harness', first);
    try {
      await connectedWithin(first, INSTALL_MILLISECONDS);
    } finally {
      await closeWindow(first).catch(() => undefined);
    }
    await closeAllButLocal();
    await noServerFolder();
    await onHostAs('root', 'sh', '-c', `iptables -I OUTPUT ${REJECT_OUTGOING}`);
    const second = 'c4082-offline';
    appendScript(dismissals(second));
    await openWindow('harness', second);
    try {
      await waitFor(
        `the failure dialog of ${second}`,
        () => recordLines('failureDialog', second).length > 0,
        FAILURE_MILLISECONDS,
      );
      const lines = recordLines(undefined, second);
      const dialog = lines.find(line => line.surface === 'failureDialog');
      const ended = lines.find(line => line.surface === 'progressEnd');
      deepStrictEqual(
        {
          question: dialog?.question,
          progressEndedFirst:
            ended !== undefined &&
            dialog !== undefined &&
            ended.time <= dialog.time,
        },
        {
          question:
            'Could not establish connection to "harness": Downloading VS Code Server failed. Please try again later.',
          progressEndedFirst: true,
        },
        JSON.stringify(
          lines.map(line => [line.surface, line.question, line.time]),
        ),
      );
    } finally {
      await onHostAs(
        'root',
        'sh',
        '-c',
        `iptables -D OUTPUT ${REJECT_OUTGOING}`,
      ).catch(() => undefined);
      await closeWindow(second).catch(() => undefined);
    }
  });
});
