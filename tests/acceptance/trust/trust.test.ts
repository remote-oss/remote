import {deepStrictEqual, rejects, strictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  appendScript,
  closeWindow,
  connectedEmpty,
  connectionLog,
  hostAnswer,
  inWindow,
  isTrusted,
  openWindowNames,
  openWindow,
  recordLines,
  trustSettled,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {INSTALL_MILLISECONDS} from '../windows/maintenance.ts';
import {
  answerDialog,
  connectedIndicator,
  dialogOf,
  pageText,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

/** The question core's startup prompt asks of a folder. */
const FOLDER_QUESTION = 'Do you trust the authors of the files in this folder?';

/** The buttons of core's startup prompt, in the order the page holds them (measured on the run's build). */
const STARTUP_BUTTONS = [
  "No, I don't trust the authors",
  'Yes, I trust the authors',
];

/** How long a window is given to show a dialog it would show, in milliseconds. */
const SETTLE_MILLISECONDS = 5000;

/** What `read` gives, or the text of what it threw, so that a read of a failure report never replaces the failure. */
async function attempt(read: () => unknown): Promise<unknown> {
  try {
    return await read();
  } catch (caught) {
    return `the read failed: ${String(caught)}`;
  }
}

describe('the trust launch (card tooling-33)', function () {
  this.timeout(300000);

  it('tooling-33: a remote folder opens untrusted, and core asks its startup question', async () => {
    await openWindow('harness', 's1');
    const trusted = await isTrusted('s1');
    const shown = await waitForDialog('s1').catch(async (caught: unknown) => {
      const held = {
        trustedNow: await attempt(() => isTrusted('s1')),
        state: await attempt(() => windowState('s1')),
        events: await attempt(() =>
          windowEvents('s1').map(
            event => `${event.event}@${String(event.time)}`,
          ),
        ),
        page: await attempt(async () => (await pageText('s1')).slice(0, 400)),
        connectionLog: await attempt(() => connectionLog().slice(-12)),
      };
      throw new Error(
        `${String(caught)}; trusted when opened ${String(trusted)}; ${JSON.stringify(held)}`,
        {cause: caught},
      );
    });
    deepStrictEqual(
      [trusted, shown.message, shown.buttons],
      [false, FOLDER_QUESTION, STARTUP_BUTTONS],
    );
  });

  it('tooling-33: trusting the folder closes the dialog, and the window becomes trusted', async () => {
    await answerDialog('s1', 'Yes, I trust the authors');
    deepStrictEqual(
      [await trustSettled('s1', true), await dialogOf('s1')],
      [true, undefined],
    );
  });

  it('tooling-33: refusing trust closes the dialog, and the window stays untrusted', async () => {
    await openWindow('harness', 's2');
    await waitForDialog('s2');
    await answerDialog('s2', "No, I don't trust the authors");
    deepStrictEqual(
      [await isTrusted('s2'), await dialogOf('s2')],
      [false, undefined],
    );
  });

  it('tooling-33: answerDialog with a label the open dialog has not fails, listing its labels', async () => {
    await openWindow('harness', 's4');
    await waitForDialog('s4');
    const failure = await answerDialog('s4', 'No such button').then(
      () => 'answered',
      (caught: unknown) => (caught as Error).message,
    );
    await answerDialog('s4', "No, I don't trust the authors");
    deepStrictEqual(
      [failure, await dialogOf('s4')],
      [
        `window s4: no button "No such button" among ${JSON.stringify(STARTUP_BUTTONS)}`,
        undefined,
      ],
    );
  });

  it('tooling-33: answerDialog with no dialog open fails, naming the window', async () => {
    await rejects(answerDialog('s2', 'Yes, I trust the authors'), {
      message: 'window s2: no dialog open',
    });
  });

  it('F-2501 AC-22: the resolve leaves an undecided folder untrusted, in Restricted Mode with core’s trust dialog', async () => {
    await openWindow('harness', 'r22');
    const state = await windowState('r22');
    const trusted = await isTrusted('r22');
    const shown = await waitForDialog('r22');
    deepStrictEqual(
      [state.remoteAuthority, trusted, shown.message],
      ['ssh-remote+harness', false, FOLDER_QUESTION],
    );
    await answerDialog('r22', "No, I don't trust the authors");
  });

  it('F-2704 AC-20 (trust-bash): from a local window whose untrusted folder keeps core’s trust question open, Connect to Host reaches the bash host in a new window that shows no trust dialog', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c20-untrusted');
    mkdirSync(folder, {recursive: true});
    const local = await openFolderWindow(folder);
    const asked = await waitForDialog(local);
    await rememberPage('local');
    const known = openWindowNames();
    appendScript([hostAnswer(local, {label: 'harness-bash'})]);
    await inWindow(local, 'opensshremotes.openEmptyWindow');
    await waitFor(
      'one new window',
      () => openWindowNames().some(each => !known.includes(each)),
      60_000,
    );
    const [next = ''] = openWindowNames().filter(each => !known.includes(each));
    await rememberPage(next);
    await connectedEmpty(
      next,
      'harness-bash',
      INSTALL_MILLISECONDS,
      'harness-bash',
    );
    const indicator = await connectedIndicator(next);
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    deepStrictEqual(
      [
        asked.message,
        indicator,
        (await windowState(next)).folders,
        (await dialogOf(local))?.message,
        await dialogOf(next),
        openWindowNames().filter(each => !known.includes(each)),
      ],
      [
        FOLDER_QUESTION,
        'SSH: harness-bash',
        [],
        FOLDER_QUESTION,
        undefined,
        [next],
      ],
    );
    await closeWindow(next);
    await answerDialog(local, "No, I don't trust the authors");
    await closeWindow(local);
  });

  it('F-2001 AC-14, F-2308 AC-26: the window connects while core’s trust question is still open, and the extension asks nothing of its own', async () => {
    await openWindow('harness', 'r14');
    const asked = await waitForDialog('r14');
    const state = await windowState('r14');
    deepStrictEqual(
      [
        asked.message,
        state.remoteName,
        (await dialogOf('r14'))?.message,
        recordLines(undefined, 'r14')
          .filter(line => !['progress', 'progressEnd'].includes(line.surface))
          .map(line => line.surface),
      ],
      [FOLDER_QUESTION, 'ssh-remote', FOLDER_QUESTION, []],
    );
  });

  it('F-2001 AC-28: the connected window is still untrusted', async () => {
    strictEqual(await isTrusted('r14'), false);
    await answerDialog('r14', "No, I don't trust the authors");
  });
});
