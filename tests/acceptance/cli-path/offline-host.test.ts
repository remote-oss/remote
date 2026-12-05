/**
 * @fileoverview A connect over the editor's command-line program to a host that can fetch nothing (F-3902 AC-25): the
 * server's source is on the window's own loopback, which the host can't reach, so the program's first `serve` asks the
 * window for the archive. When the window can fetch it, the window relays it and connects (card #4086); when the source
 * never answers, the window gives the download up when it makes no progress, and ends in F-2601's dialog with the
 * download reason, the setup notification closed first (card #4082).
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  appendScript,
  closeWindow,
  connectedWithin,
  connectionLog,
  onHostAs,
  openWindow,
  recordLines,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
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

/** The setting that names the server's source. */
const TEMPLATE_SETTING = 'remote.SSH.serverDownloadUrlTemplate';

/** A server source on the window's loopback, which the host can't reach: `segment` chooses how the download host answers. */
function windowOnlySource(segment: 'ok' | 'hang'): string {
  return `${variable('HARNESS_DOWNLOADS_LOCAL')}/${segment}/\${os}-\${arch}/\${commit}`;
}

/** The paths of the requests the download host logged after the first `mark` lines. */
function requestPathsAfter(mark: number): string[] {
  return requestLines()
    .slice(mark)
    .map(line => line.split(' ')[2] ?? '');
}

/** The lines of the download host's request log. */
function requestLines(): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '');
}

/** Places the program on a fresh host with a first window, then removes the server it fetched and cuts the host off. */
async function offlineHostWithCli(): Promise<void> {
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
}

/** Lets the host make outgoing connections again. */
async function hostBackOnline(): Promise<void> {
  await onHostAs(
    'root',
    'sh',
    '-c',
    `iptables -D OUTPUT ${REJECT_OUTGOING}`,
  ).catch(() => undefined);
}

/** Removes the server the program keeps on the host, with the program itself left in place. */
async function noServerFolder(): Promise<void> {
  await onHostAs(
    'harness',
    'sh',
    '-c',
    `pkill -f '${DATA_FOLDER.replace('/.', '/[.]')}/servers' || true; rm -rf '${DATA_FOLDER}'/cli/servers`,
  );
}

/** What a window that connected through the relay shows of it: the relay's log lines, and the archive requests made. */
async function relayedConnect(
  name: string,
  settings: Readonly<Record<string, unknown>>,
): Promise<{relayLines: string[]; archiveRequests: number}> {
  await userSettings({[TEMPLATE_SETTING]: windowOnlySource('ok'), ...settings});
  const logMark = connectionLog().length;
  const requestMark = requestLines().length;
  await openWindow('harness', name);
  try {
    await connectedWithin(name, INSTALL_MILLISECONDS);
  } finally {
    await closeWindow(name).catch(() => undefined);
  }
  await closeAllButLocal();
  return {
    relayLines: connectionLog()
      .slice(logMark)
      .filter(line => line.includes('the server archive')),
    archiveRequests: requestPathsAfter(requestMark).filter(path =>
      path.startsWith('/ok/'),
    ).length,
  };
}

describe('a connect to a host that can fetch nothing, over the CLI (cards #4082, #4086)', function () {
  this.timeout(900_000);

  after(hostBackOnline);

  it('F-3902 AC-25 (c4086-answered): with the server reachable only from the window, the CLI asks the window for it, the window relays it to 100 % and connects, with remote.SSH.localServerDownload unset and "off"', async () => {
    const seen = await keepingSettings(async () => {
      await offlineHostWithCli();
      try {
        const settingUnset = await relayedConnect('c4086-unset', {});
        await noServerFolder();
        const settingOff = await relayedConnect('c4086-off', {
          'remote.SSH.localServerDownload': 'off',
        });
        return {settingUnset, settingOff};
      } finally {
        await hostBackOnline();
      }
    });
    const relayed = {
      relayLines: [
        'the CLI asks the window for the server archive',
        'the server archive for the CLI: relayed at 100 %',
      ],
      archiveRequests: 1,
    };
    deepStrictEqual(seen, {settingUnset: relayed, settingOff: relayed});
  });

  it('F-3902 AC-25 (c4082-offline): when the server never comes, the connect ends in the failure dialog with the download reason, and the setup notification ended before it', async () => {
    await keepingSettings(async () => {
      await offlineHostWithCli();
      const second = 'c4082-offline';
      await userSettings({[TEMPLATE_SETTING]: windowOnlySource('hang')});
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
        await hostBackOnline();
        await closeWindow(second).catch(() => undefined);
      }
    });
  });
});
