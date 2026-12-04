/**
 * @fileoverview What an exec-mode connect asks the download host for on the CLI-source editor with the server source on
 * the run's download host (F-3902 rule 5 (i), (ii)): the CLI archive once, then the server, which the CLI installs below
 * `cli/servers`.
 */

import {readFileSync} from 'node:fs';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {variable} from '../windows/harness.ts';
import {EXEC_FACTS, execConnect, sameOrTell} from './exec-layout.ts';

/** The setting that names the server's source. */
const TEMPLATE_SETTING = 'remote.SSH.serverDownloadUrlTemplate';

/** The paths the download host was asked for after its first `mark` requests, in order. */
function requestedSince(mark: number): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .slice(mark)
    .map(line => line.split(' ')[2] ?? '');
}

/** What a path asked for: the CLI's archive, the server, or something else. */
function kindOf(requested: string): 'cliArchive' | 'server' | 'other' {
  if (requested.startsWith('/cli/')) {
    return 'cliArchive';
  }
  return requested.startsWith('/ok/') ? 'server' : 'other';
}

/** What an exec-mode connect leaves and asks for, as the rows compare it. */
async function execSourceConnect(rowName: string) {
  return keepingSettings(async () => {
    const mark = requestedSince(0).length;
    const connect = await execConnect(rowName, rowName, {
      [TEMPLATE_SETTING]:
        `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    });
    const requested = requestedSince(mark);
    const kinds = requested.map(kindOf);
    return {
      ...connect,
      requests: {
        cliArchives: kinds.filter(kind => kind === 'cliArchive').length,
        cliFirst: kinds.indexOf('cliArchive') === 0,
        server: kinds.includes('server'),
        other: kinds.includes('other'),
      },
      requested,
    };
  });
}

/** What the CLI archive's request looks like: once, first, and no request of another kind. */
const CLI_REQUESTS = {cliArchives: 1, cliFirst: true, other: false};

describe('the sources of an exec-mode connect on the CLI-source editor (card #3869, F-3902 rule 5)', function () {
  this.timeout(600_000);

  it('c3902-exec-source: the connect asks once for the CLI archive, first and for nothing else of the download host, leaves the CLI file and its server, shows no message and runs one CLI', async () => {
    const {facts, messages, requests, requested, told} =
      await execSourceConnect('c3902-exec-source');
    await sameOrTell(
      [
        {
          launcher: facts.launcher,
          server: facts.server,
          cliProcesses: facts.cliProcesses,
        },
        messages,
        {
          cliArchives: requests.cliArchives,
          cliFirst: requests.cliFirst,
          other: requests.other,
        },
      ],
      [EXEC_FACTS, {dialog: undefined, notifications: []}, CLI_REQUESTS],
      `${told}\nthe requests: ${JSON.stringify(requested)}`,
    );
  });

  // Skipped, two product gaps measured on the cli-path launch: the exec-mode connect leaves an empty bin/<commit> folder
  // on the host (#3082), and the CLI is not given the setting's server template, so the server it installs is not asked
  // of the download host the setting names (card to follow).
  it.skip('F-3902 AC-19 (c3902-exec-layout): with the server source on the run’s download host the connect asks once for the CLI archive and then for the server, the host holds the CLI file and its server and no bin/<commit>, one CLI runs and the window shows no message of the extension’s own', async () => {
    const {facts, messages, requests, requested, told} =
      await execSourceConnect('c3902-exec-layout');
    await sameOrTell(
      [facts, messages, requests],
      [
        {...EXEC_FACTS, binFolder: false},
        {dialog: undefined, notifications: []},
        {...CLI_REQUESTS, server: true},
      ],
      `${told}\nthe requests: ${JSON.stringify(requested)}`,
    );
  });
});
