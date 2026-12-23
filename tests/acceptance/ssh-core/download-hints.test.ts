import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  onHostAs,
  openWindow,
  recordLines,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hintRecords} from '../windows/hint-store.ts';
import {
  closeAllButLocal,
  dismissals,
  freshHost,
} from '../windows/maintenance.ts';
import {keepingSettings, PLATFORMS} from '../windows/tunnel-support.ts';
import {
  cellsOf,
  firstRowOf,
  wholeTableOf,
} from '../windows/troubleshooting-support.ts';

/** STR:S049 and STR:S050 with the setting's name filled in. */
const LOCALLY =
  'Enable remote.SSH.localServerDownload to allow VS Code to download the required resources locally';
const VIA_LOCAL_MACHINE =
  'Enable remote.SSH.localServerDownload to allow VS Code to download the required resources via your local machine and then upload them to the remote server';

/** The mitigations of the hints of the records that started at or after `since` (an ISO time). */
function storedMitigations(since: string): string[] {
  return hintRecords()
    .filter(record => record.started >= since)
    .flatMap(record => record.hints.flatMap(hint => hint.mitigations ?? []));
}

/** Opens window `name` on the host under `template` with the local download off, and waits until its failure is in the hint store. */
async function failedWith(
  name: string,
  template: string,
  wanted: string,
): Promise<string[]> {
  await freshHost();
  await userSettings({
    ...PLATFORMS,
    'remote.SSH.serverDownloadUrlTemplate': template,
    'remote.SSH.localServerDownload': 'off',
  });
  appendScript(dismissals(name));
  const since = new Date().toISOString();
  await openWindow('harness', name);
  try {
    await waitFor(
      'the failure dialog',
      () => recordLines('failureDialog', name).length > 0,
      180_000,
    );
    await waitFor(
      'the stored hint',
      () => storedMitigations(since).includes(wanted),
      60_000,
    ).catch(() => undefined);
    return storedMitigations(since);
  } finally {
    await closeWindow(name).catch(() => undefined);
  }
}

describe('the hints of a host download that fails with the local download off (card coverage-87)', function () {
  this.timeout(600_000);

  after(async () => {
    await closeAllButLocal();
  });

  it('F-2405 AC-20 (c87-hint-404): a host download that fails with local download off stores a hint whose mitigations include S049', async () => {
    await keepingSettings(async () => {
      const mitigations = await failedWith(
        'c87-hint-404',
        `${variable('HARNESS_DOWNLOADS_HTTP')}/missing/\${os}-\${arch}/\${commit}`,
        LOCALLY,
      );
      deepStrictEqual(
        mitigations.includes(LOCALLY),
        true,
        JSON.stringify(mitigations),
      );
    });
  });

  it('F-2405 AC-20 (c87-hint-nofetch): a host with neither curl nor wget and local download off stores a hint whose mitigations include S050', async () => {
    await keepingSettings(async () => {
      const moved = (
        await onHostAs(
          'root',
          'sh',
          '-c',
          'for t in curl wget; do p=$(command -v $t); [ -n "$p" ] && mv $p $p.off && echo $p; done; true',
        )
      )
        .split('\n')
        .filter(each => each !== '');
      try {
        const mitigations = await failedWith(
          'c87-hint-nofetch',
          `${variable('HARNESS_DOWNLOADS_LOCAL')}/ok/\${os}-\${arch}/\${commit}`,
          VIA_LOCAL_MACHINE,
        );
        deepStrictEqual(
          mitigations.includes(VIA_LOCAL_MACHINE),
          true,
          JSON.stringify(mitigations),
        );
      } finally {
        for (const each of moved) {
          await onHostAs('root', 'mv', `${each}.off`, each);
        }
      }
    });
  });

  it('F-2403 AC-28 (c5606-download-failed-table): the troubleshooting table of a failed host download has the row ServerDownloadFailed with the message of STR:S003 and STR:S043 and the five mitigations in order, and the dialog is unchanged', async () => {
    await keepingSettings(async () => {
      const name = 'c5606-table';
      await freshHost();
      await userSettings({
        ...PLATFORMS,
        'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_HTTP')}/missing/\${os}-\${arch}/\${commit}`,
        'remote.SSH.localServerDownload': 'off',
        'remote.SSH.experimental.enhancedSessionLogs': true,
        'terminal.integrated.tabs.hideCondition': 'never',
        'terminal.integrated.fontSize': 6,
      });
      appendScript(dismissals(name));
      await openWindow('harness', name);
      try {
        await waitFor(
          'the failure dialog',
          () => recordLines('failureDialog', name).length > 0,
          180_000,
        );
        const dialog = recordLines('failureDialog', name).at(-1)?.question;
        const table = await wholeTableOf(name);
        const [status, message, mitigations] = firstRowOf(table);
        deepStrictEqual(
          {
            dialog,
            header: cellsOf(table[1]),
            status,
            message,
            mitigations: (mitigations ?? '')
              .split('•')
              .map(each => each.trim())
              .filter(each => each !== ''),
          },
          {
            dialog:
              'Could not establish connection to "harness": Downloading VS Code Server failed. Please try again later.',
            header: ['Status', 'Message', 'Mitigations', 'Resources'],
            status: 'ServerDownloadFailed',
            message:
              'A VS Code Server matching your local installation could not be downloaded from the internet. (Downloading VS Code Server failed. Please try again later.)',
            mitigations: [
              'Ensure that the remote server has internet access and has access to the VS Code CDN',
              'If your remote server is behind a firewall, ask your IT department to allow access to the VS Code CDN',
              LOCALLY,
              "If your remote server is behind a proxy, provide the proxy URL with setting 'remote.SSH.httpProxy' or 'remote.SSH.httpsProxy'",
              'Update VS Code and try again later',
            ],
          },
        );
      } finally {
        await userSettings({
          'remote.SSH.experimental.enhancedSessionLogs': undefined,
        }).catch(() => undefined);
        await closeWindow(name).catch(() => undefined);
      }
    });
  });
});
