import {deepStrictEqual} from 'node:assert';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  appendScript,
  connectedWithin,
  connectionLog,
  cutHostNetwork,
  inWindow,
  nextEmptyName,
  onHost,
  openWindow,
  reloadWindow,
  restoreHostNetwork,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {closeAllButLocal, pickHost, runWith} from '../windows/maintenance.ts';
import {
  answerEntry,
  dialogLines,
  dismissals,
  failureOf,
  fixtureFolder,
  markerOf,
  openConnected,
  platformScript,
  SETTING,
  withSetting,
} from './support.ts';

/** The row's script `<base>`, which adds the line `ran` to its marker each time it runs. */
function ranScript(base: string): string {
  return platformScript(
    base,
    'echo ran >> "$MARKER"',
    "Add-Content -LiteralPath $MARKER -Value 'ran'",
  );
}

/** The dialog lines that were shown, not the ones that wait. */
function shown(window: string): number {
  return dialogLines(window).filter(line => line.held !== true).length;
}

describe('the pre-connection script and what else a window does (card connect-87)', function () {
  this.timeout(600_000);

  afterEach(closeAllButLocal);

  it('F-2108 AC-30 (once): a reconnection and a kill of the server run no script and ask nothing', async () => {
    const script = ranScript('once');
    appendScript([answerEntry('po30', 'Allow')]);
    await withSetting(script, async () => {
      await openConnected('po30');
      const attempts = connectionLog().length;
      cutHostNetwork();
      try {
        await waitFor(
          'po30 to try again',
          () =>
            Promise.resolve(
              connectionLog()
                .slice(attempts)
                .some(line => line.includes('reconnection')),
            ),
          180_000,
        );
      } finally {
        restoreHostNetwork();
      }
      await connectedWithin('po30', 120_000);
      await runWith('po30', 'opensshremotes.cleanRemoteServer', [
        pickHost('harness'),
        {surface: 'notice', match: 'VS Code Server on', answer: 'dismiss'},
      ]);
    });
    deepStrictEqual([shown('po30'), markerOf(script)], [1, 'ran\n']);
  });

  it('F-2108 AC-32 (workspace-and-folder-settings): the setting of a local workspace file applies on the first load, and the one of the remote folder from the second load on, each with the confirmation dialog for that path', async () => {
    const script = ranScript('scoped');
    const home = '/home/harness';
    await onHost('mkdir', '-p', `${home}/po32/.vscode`, `${home}/po32w`);
    await onHost(
      'sh',
      '-c',
      `printf '%s' '${JSON.stringify({[SETTING]: script})}' > ${home}/po32/.vscode/settings.json`,
    );
    const workspace = path.join(fixtureFolder(), 'scoped.code-workspace');
    writeFileSync(
      workspace,
      JSON.stringify({
        remoteAuthority: 'ssh-remote+harness',
        folders: [{uri: `vscode-remote://ssh-remote+harness${home}/po32w`}],
        settings: {[SETTING]: script},
      }),
    );
    appendScript([
      answerEntry('po32', 'Allow'),
      answerEntry('po32w', 'Allow'),
      answerEntry(nextEmptyName(), 'Allow'),
    ]);
    const before = new Set(windowNames());
    await inWindow(
      'local',
      'acceptance.agent.openWindow',
      pathToFileURL(workspace).href,
    );
    let name = '';
    await waitFor(
      'the dialog of the window of the workspace file',
      () => {
        name = windowNames().find(each => !before.has(each)) ?? '';
        return Promise.resolve(name !== '' && shown(name) > 0);
      },
      180_000,
    );
    await connectedWithin(name, 120_000);
    await openWindow('harness', 'po32');
    await connectedWithin('po32', 120_000);
    const first = shown('po32');
    await reloadWindow('po32');
    await connectedWithin('po32', 120_000);
    const named = ['po32', name].map(window =>
      dialogLines(window)
        .filter(line => line.held !== true)
        .map(line => line.detail?.includes(script) === true),
    );
    deepStrictEqual(
      [shown(name), first, shown('po32'), named],
      [1, 0, 1, [[true], [true]]],
    );
  });

  it("F-2108 AC-35 (deleted): a confirmed script that was deleted fails with the read's detail and no dialog, and its entry stays", async () => {
    const script = ranScript('deleted');
    appendScript([
      answerEntry('po35a', "Allow and Don't Ask Again"),
      ...dismissals('po35b'),
    ]);
    const question = await withSetting(script, async () => {
      await openConnected('po35a');
      rmSync(script);
      return (await failureOf('po35b')).question;
    });
    ranScript('deleted');
    await withSetting(script, () => openConnected('po35c'));
    deepStrictEqual(
      [question, shown('po35b'), shown('po35c')],
      [
        `Could not establish connection to "harness": ENOENT: no such file or directory, open '${script}'.`,
        0,
        0,
      ],
    );
  });
});
