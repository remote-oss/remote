/**
 * @fileoverview The rows of F-2304 that read the window's own progress and title (audit #3866): what a connect that
 * works, a reload, a connect that finds the server, a Close Remote Connection and a Retry show of the progress
 * notification, the indicator and the title, in the window and in the record of its connect.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  connectedWithin,
  heldLines,
  inWindow,
  nextEmptyWindow,
  openWindow,
  recordLines,
  reloadWindow,
  signal,
  userSettings,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {closeAllButLocal, dismissals} from '../windows/maintenance.ts';
import {
  notifications,
  statusItemText,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';

/** The start of the message of the progress notification. */
const PROGRESS = 'Setting up SSH Host';

/** The progress notifications among `texts`. */
function progressOf(texts: readonly string[]): string[] {
  return texts.filter(text => text.startsWith(PROGRESS));
}

describe('the progress of a connect in the window (audit #3866, F-2304)', function () {
  this.timeout(900_000);
  beforeEach(async () => {
    await closeAllButLocal();
    await userSettings({...PLATFORMS});
  });

  it('F-2304 AC-7 (c3866-resolved): when the resolver returns the progress notification is gone within about a second and the title carries [SSH: <alias>]', async () => {
    const name = 'c3866-resolved';
    await openWindow('harness', name);
    await waitFor(
      'the progress to end',
      () => recordLines('progressEnd', name).length > 0,
      120_000,
    );
    const ended = recordLines('progressEnd', name)[0]?.time ?? Date.now();
    // About a second, with the margin a loaded runner needs.
    await new Promise(resolve =>
      setTimeout(resolve, Math.max(0, ended + 1500 - Date.now())),
    );
    const toasts = progressOf(await notifications(name));
    const title = await windowTitle(name);
    await connectedWithin(name, 120_000);
    deepStrictEqual(
      [toasts, title.includes('[SSH: harness]')],
      [[], true],
      `the title read ${JSON.stringify(title)}`,
    );
  });

  it('F-2304 AC-9 (c3866-reload): a reload of a connected window with the local server running comes back connected with no progress notification at any time', async function () {
    skipWhereNoLocalServer(this);
    const name = 'c3866-reload';
    await openWindow('harness', name);
    await connectedWithin(name, 120_000);
    const before = recordLines('progress', name).length;
    await reloadWindow(name);
    const seen: string[] = [];
    const limit = Date.now() + 60_000;
    let connected = false;
    while (!connected && Date.now() < limit) {
      seen.push(...progressOf(await notifications(name).catch(() => [])));
      connected = await connectedWithin(name, 1000).then(
        () => true,
        () => false,
      );
    }
    seen.push(...progressOf(await notifications(name)));
    deepStrictEqual(
      [connected, seen, recordLines('progress', name).length - before],
      [true, [], 0],
    );
  });

  it('F-2304 AC-10 (c3866-installed): a window that connects to a host with the server already installed shows neither the download phase nor the install phase', async () => {
    await openWindow('harness', 'c3866-first');
    await connectedWithin('c3866-first', 180_000);
    await closeWindow('c3866-first');
    await openWindow('harness', 'c3866-installed');
    await connectedWithin('c3866-installed', 120_000);
    const phases = recordLines('progress', 'c3866-installed').map(
      line => line.question,
    );
    deepStrictEqual(
      phases.filter(
        phase =>
          phase.includes('Downloading VS Code Server') ||
          phase.includes('Installing VS Code Server'),
      ),
      [],
      `the phases were ${JSON.stringify(phases)}`,
    );
  });

  it('F-2304 AC-16 (c3866-close): Close Remote Connection while a connect waits in a phase with no prompt turns the window into an empty local window with no message', async () => {
    const name = 'c3866-close';
    await openWindow('held', name);
    await waitFor(
      'the progress to show',
      async () => progressOf(await notifications(name)).length > 0,
      60_000,
    );
    const empty = await nextEmptyWindow(() =>
      inWindow(name, 'workbench.action.remote.close'),
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    const state = await windowState(empty);
    deepStrictEqual(
      [
        state.remoteName,
        state.folders,
        await notifications(empty),
        recordLines('failureDialog', name),
      ],
      [null, [], [], []],
    );
  });

  it('F-2304 AC-18 (c3866-retry): Retry after a failed connect takes the suffix off the title, shows Opening Remote... again and starts the progress again', async () => {
    const name = 'c3866-retry';
    await userSettings({...PLATFORMS, 'remote.SSH.connectTimeout': 15});
    appendScript([
      {
        surface: 'failureDialog',
        match: 'Could not establish connection',
        answer: {button: 'Retry'},
        window: name,
        after: 'c3866-retry',
      },
      ...dismissals(name),
    ]);
    await openWindow('blackhole', name);
    await waitFor(
      'the failure dialog to wait',
      () => heldLines(name).length > 0,
      120_000,
    );
    const failedIndicator = await statusItemText(
      name,
      'status.host',
      'Disconnected from SSH',
      30_000,
    );
    // Core paints the label of the host after the indicator.
    await waitFor(
      'the suffix on the title',
      async () =>
        withoutAdministratorMark(await windowTitle(name)).endsWith('[SSH]]'),
      15_000,
    ).catch(() => undefined);
    const failed = {
      title: withoutAdministratorMark(await windowTitle(name)),
      indicator: failedIndicator,
    };
    const startsBefore = recordLines('progress', name).filter(
      line => line.question === `${PROGRESS} blackhole`,
    ).length;
    signal('c3866-retry');
    const indicator = await statusItemText(
      name,
      'status.host',
      'Opening Remote...',
      30_000,
    );
    const title = withoutAdministratorMark(await windowTitle(name));
    await waitFor(
      'the progress again',
      () =>
        recordLines('progress', name).filter(
          line => line.question === `${PROGRESS} blackhole`,
        ).length > startsBefore,
      30_000,
    );
    deepStrictEqual(
      [
        failed.title.endsWith('[SSH]]'),
        failed.indicator,
        title.includes('[SSH'),
        indicator,
      ],
      [true, 'Disconnected from SSH', false, 'Opening Remote...'],
      `the failed title read ${JSON.stringify(failed.title)} and the retry's ${JSON.stringify(title)}`,
    );
  });
});
