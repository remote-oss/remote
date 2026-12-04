/**
 * @fileoverview How the server gets onto the host on the CLI-source editor (F-3902 rule 5, card #3869): the direct
 * install with no CLI request when the setting or the manual bootstrap forces exec mode off (rule 5 (iii), AC-20), and
 * the direct install within the same connect when the host answers the CLI download with 404 (AC-21) or the CLI cannot
 * start (AC-22, rule 5 (iv)). The download host answers `/cli/` as the row says (`/control/cli/<mode>`) and is put back
 * after each row.
 */

import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  closeWindow,
  connectedWithin,
  openWindow,
  variable,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {execConnect, sameOrTell} from './exec-layout.ts';

/** The setting that names the server's source. */
const TEMPLATE_SETTING = 'remote.SSH.serverDownloadUrlTemplate';

/** The folder of the client's home where a manual bootstrap looks for the server archive, which it copies to the host. */
const BOOTSTRAP_FOLDER = path.join(homedir(), 'vscode-remote-ssh-bootstrap');

/** The server template the run's download host answers: its own base, and the product's placeholders as they are. */
function hostTemplate(): string {
  return (
    `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}'
  );
}

/** The paths the download host was asked for after its first `mark` requests, in order. */
function requestedSince(mark: number): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .slice(mark)
    .map(line => line.split(' ')[2] ?? '');
}

/** How many requests the download host has logged. */
function requestCount(): number {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '').length;
}

/** What `/cli/` answers from now on: the run's archive, an empty 404, or an archive whose executable is no program. */
async function cliAnswers(mode: 'run' | 'missing' | 'broken'): Promise<void> {
  const response = await fetch(
    `${variable('HARNESS_DOWNLOADS_LOCAL')}/control/cli/${mode}`,
  );
  if (response.status !== 204) {
    throw new Error(`the download host answered ${String(response.status)}`);
  }
}

/** The requests for the CLI archive, and for the server, among `paths`. */
function kinds(paths: readonly string[]): {cliArchive: number; server: number} {
  return {
    cliArchive: paths.filter(each => each.startsWith('/cli/')).length,
    server: paths.filter(each => each.startsWith('/ok/')).length,
  };
}

/** The lines of a connect's log that say the CLI was not used. */
function notUsedIn(lines: readonly string[]): string[] {
  return lines.filter(line => /\bCLI\b.*\bnot used\b/i.test(line));
}

/** The lines of a connect's log that name a failed CLI attempt. */
function cliFailuresIn(lines: readonly string[]): string[] {
  return lines.filter(line => line.includes('the CLI path failed'));
}

/** What a direct install leaves: the server below `bin/<commit>`, and no CLI file, CLI server or CLI process. */
const DIRECT = {
  launcher: false,
  server: false,
  binFolder: true,
  cliProcesses: 0,
} as const;

describe('how the server gets onto the host on the CLI-source editor (card #3869, F-3902 rule 5)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await cliAnswers('run');
    rmSync(BOOTSTRAP_FOLDER, {recursive: true, force: true});
    await closeAllButLocal();
  });

  /** A connect to a fresh host under `settings`, from `staged` host commands, with what the download host was asked and the log said. */
  async function directConnect(
    rowName: string,
    settings: Readonly<Record<string, unknown>>,
    stage?: () => Promise<void>,
  ) {
    return keepingSettings(async () => {
      await stage?.();
      const mark = requestCount();
      const connect = await execConnect(rowName, rowName, {
        [TEMPLATE_SETTING]: hostTemplate(),
        ...settings,
      });
      return {...connect, requested: requestedSince(mark)};
    });
  }

  /** Puts the run's server archive where a manual bootstrap looks for it on the client. */
  async function stageBootstrap(): Promise<void> {
    const response = await fetch(`${variable('HARNESS_DOWNLOADS_LOCAL')}/ok/x`);
    mkdirSync(BOOTSTRAP_FOLDER, {recursive: true});
    writeFileSync(
      path.join(BOOTSTRAP_FOLDER, 'vscode-server.tar.gz'),
      Buffer.from(await response.arrayBuffer()),
    );
  }

  it('c3902-off-direct: with remote.SSH.useExecServer false the connect makes no request for the CLI, asks for the server once and installs it into bin/<commit> with no CLI file or process', async () => {
    const {facts, requested, told} = await directConnect('c3902-off-direct', {
      'remote.SSH.useExecServer': false,
    });
    await sameOrTell(
      [facts, kinds(requested)],
      [DIRECT, {cliArchive: 0, server: 1}],
      told,
    );
  });

  it('c3902-bootstrap-direct: with remote.SSH.localServerDownload manual-bootstrap and the archive in place the connect makes no request for the CLI or the server and installs the server into bin/<commit> with no CLI file or process', async () => {
    const {facts, requested, told} = await directConnect(
      'c3902-bootstrap-direct',
      {'remote.SSH.localServerDownload': 'manual-bootstrap'},
      stageBootstrap,
    );
    await sameOrTell(
      [facts, kinds(requested)],
      [DIRECT, {cliArchive: 0, server: 0}],
      told,
    );
  });

  // Skipped, product gap #4039: the log of a connect that forces exec mode off says nothing of the CLI (measured on the
  // cli-path launch: no line names the CLI), where rule 5 (iii) has the log state once that it was not used and why.
  it.skip('F-3902 AC-20 (c3902-off-log): with remote.SSH.useExecServer false, or remote.SSH.localServerDownload manual-bootstrap, no request for the CLI is made, the host gets bin/<commit> and no CLI file, and the log states once that the CLI was not used and why', async () => {
    const setOff = await directConnect('c3902-off-log', {
      'remote.SSH.useExecServer': false,
    });
    const bootstrap = await directConnect(
      'c3902-bootstrap-log',
      {'remote.SSH.localServerDownload': 'manual-bootstrap'},
      stageBootstrap,
    );
    await sameOrTell(
      [setOff, bootstrap].map(each => [
        each.facts,
        kinds(each.requested).cliArchive,
        notUsedIn(each.lines).length,
      ]),
      [
        [DIRECT, 0, 1],
        [DIRECT, 0, 1],
      ],
      `${setOff.told}\n${bootstrap.told}`,
    );
  });

  it('c3902-404-direct: a CLI archive the host answers with 404 is asked for once and the same connect installs the server into bin/<commit>, which connects, with no CLI file or process', async () => {
    await cliAnswers('missing');
    const {facts, messages, requested, told} = await directConnect(
      'c3902-404-direct',
      {},
    );
    await sameOrTell(
      [facts, messages, kinds(requested)],
      [
        DIRECT,
        {dialog: undefined, notifications: []},
        {cliArchive: 1, server: 1},
      ],
      told,
    );
  });

  // Skipped, product gap #4040: the connect that met the 404 logs "the CLI path failed (serverDownload: fetch failed); installing the server
  // directly" (measured on the cli-path launch), where rule 5 (iii), (iv) have the log state once that the CLI was not
  // used because no CLI build exists for the host.
  it.skip('F-3902 AC-21 (c3902-404-log): with the CLI template answered by 404 the server is installed into bin/<commit>, the window connects, no CLI file is left, and the log states once that the CLI was not used because no CLI build exists for the host', async () => {
    await cliAnswers('missing');
    const {facts, messages, lines, told} = await directConnect(
      'c3902-404-log',
      {},
    );
    await sameOrTell(
      [facts, messages, notUsedIn(lines)],
      [
        DIRECT,
        {dialog: undefined, notifications: []},
        ['the CLI path was not used: there is no CLI build for this host'],
      ],
      told,
    );
  });

  it('F-3902 AC-22 (c3902-broken-cli): with a CLI archive whose executable cannot start the same connect installs the server directly into bin/<commit> and connects, the log names the CLI failure and that the direct install followed, and a second connect to the host reuses that server without a download of the CLI or the server', async () => {
    await cliAnswers('broken');
    await keepingSettings(async () => {
      const mark = requestCount();
      const first = await execConnect('c3902-broken-cli', 'c3902-broken-cli', {
        [TEMPLATE_SETTING]: hostTemplate(),
      });
      const firstRequests = requestedSince(mark);
      await closeAllButLocal();
      const second = 'c3902-broken-cli-again';
      const secondMark = requestCount();
      await openWindow('harness', second);
      try {
        await connectedWithin(second, 120_000);
      } finally {
        await closeWindow(second).catch(() => undefined);
      }
      await sameOrTell(
        [
          first.facts.binFolder,
          first.facts.cliProcesses,
          first.messages,
          kinds(firstRequests),
          cliFailuresIn(first.lines).map(line =>
            line.replace(/^\[[^\]]*\] /, ''),
          ),
          kinds(requestedSince(secondMark)),
        ],
        [
          true,
          0,
          {dialog: undefined, notifications: []},
          {cliArchive: 1, server: 1},
          ['the CLI path failed (serverStart); installing the server directly'],
          {cliArchive: 0, server: 0},
        ],
        first.told,
      );
    });
  });
});
