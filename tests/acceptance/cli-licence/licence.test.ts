/**
 * @fileoverview The licence gate on the CLI path (F-3902 rule 5 (iii) and rule 11, AC-23), on the licence copy of the
 * editor: its `product.json` lists licence lines of the run's own and names their terms on the download host, so a
 * server that the setting sends to the download host is one whose terms the user must accept first. The launch has no
 * script, so the dialog is the real one, drawn in the window, and the row answers it as a user does. No publisher's host
 * or terms are involved: the host is the run's own and the terms its placeholder.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {fixtureTermsProblem} from '../../../tools/acceptance-cli-editor.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  closeWindow,
  connectedWithin,
  connectionLog,
  editorProduct,
  onHostAs,
  openWindow,
  userSettings,
  variable,
} from '../windows/harness.ts';
import {DATA_FOLDER, freshHost} from '../windows/maintenance.ts';
import {answerDialog, dialogOf, waitForDialog} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';

/** The setting that names the server's source. */
const TEMPLATE_SETTING = 'remote.SSH.serverDownloadUrlTemplate';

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

/** The requests for the CLI archive, and for the server, among `paths`. */
function kinds(paths: readonly string[]): {cliArchive: number; server: number} {
  return {
    cliArchive: paths.filter(each => each.startsWith('/cli/')).length,
    server: paths.filter(each => each.startsWith('/ok/')).length,
  };
}

/** The names a host listing gives, none when the folder is not there. */
async function namesIn(folder: string): Promise<string[]> {
  return (
    await onHostAs(
      'harness',
      'sh',
      '-c',
      `ls -1A '${folder}' 2>/dev/null; true`,
    )
  )
    .split('\n')
    .filter(name => name !== '');
}

/** The lines of a connect's log that say why the CLI was not used. */
function notUsedIn(lines: readonly string[]): string[] {
  return lines.filter(line => line.includes('the CLI path was not used'));
}

describe('the licence gate on the CLI path (card #3869, F-3902 rule 11)', function () {
  this.timeout(600_000);

  after(async () => {
    await closeWindow('c3902-licence').catch(() => undefined);
  });

  it("F-3902 AC-23 (c3902-licence): with the server's source on a download host whose terms the editor lists, a connect to a fresh host asks for the licence before any request, and after Accept and Continue installs the server into bin/<commit> with no request for the CLI, the log saying once that the CLI was not used because the terms had to be accepted", async () => {
    await freshHost();
    await onHostAs('harness', 'rm', '-rf', `${DATA_FOLDER}/cli`);
    const marked = await keepingSettings(async () => {
      await userSettings({...PLATFORMS, [TEMPLATE_SETTING]: hostTemplate()});
      const mark = requestCount();
      const logMark = connectionLog().length;
      await openWindow('harness', 'c3902-licence');
      const asked = await waitForDialog('c3902-licence', 120_000);
      // The dialog is up and the host is asked nothing while it waits.
      await new Promise(resolve => setTimeout(resolve, 3000));
      const beforeAnswer = requestedSince(mark);
      // The row accepts the run's own placeholder terms and no other: the check is before the click.
      const notFixture = fixtureTermsProblem(
        asked.details,
        variable('HARNESS_DOWNLOADS_LOCAL'),
      );
      if (notFixture !== undefined) {
        throw new Error(notFixture);
      }
      await answerDialog('c3902-licence', 'Accept and Continue');
      await connectedWithin('c3902-licence', 120_000);
      return {
        asked,
        beforeAnswer,
        requested: requestedSince(mark),
        lines: connectionLog().slice(logMark),
        dialogAfter: await dialogOf('c3902-licence'),
      };
    });
    const {commit} = editorProduct();
    deepStrictEqual(
      {
        message: marked.asked.message,
        beforeAnswer: marked.beforeAnswer,
        requested: kinds(marked.requested),
        notUsed: notUsedIn(marked.lines).map(line =>
          line.slice(line.indexOf('the CLI path was not used')),
        ),
        binFolder: (await namesIn(`${DATA_FOLDER}/bin`)).includes(commit),
        cliServers: await namesIn(`${DATA_FOLDER}/cli/servers`),
        dialogAfter: marked.dialogAfter,
      },
      {
        message: "Accept the server's licence terms?",
        beforeAnswer: [],
        requested: {cliArchive: 0, server: 1},
        notUsed: [
          "the CLI path was not used: the server's terms must be accepted first",
        ],
        binFolder: true,
        cliServers: [],
        dialogAfter: undefined,
      },
    );
  });
});
