import {deepStrictEqual} from 'node:assert';
import {closeWindow, rendererLines, waitFor} from '../windows/harness.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {
  dialogOf,
  statusBarText,
  toastFacts,
  toastsOnceSettled,
} from '../windows/renderer.ts';

/**
 * Core's notice when no installed extension resolves an authority's outer part: core activates each segment's resolver
 * before any runs, so the WSL resolver is never called.
 */
const CORE_NO_RESOLVER =
  'Failed to connect to the remote extension host server (Error: No remote extension installed to resolve no-such-family.)';

/** Core's renderer line for a resolve that ended in a handled NotAvailable. */
const HANDLED = 'returned an error {"code":"NotAvailable","detail":true}';

describe('the WSL connect where WSL cannot run (card #5226)', function () {
  this.timeout(300_000);

  it('F-6201 AC-19 (con6-bad-outer): an authority whose outer part no installed resolver handles shows no notification or dialog of ours, and the window stays unconnected; core’s own notice that no extension resolves the outer is core’s', async () => {
    const label = 'c6-bad-outer';
    try {
      await openAddress(
        `vscode-remote://wsl+Ubuntu@no-such-family+host/home/user/${label}`,
        label,
      );
      await toastsOnceSettled(label);
      const facts = await toastFacts(label);
      const indicator = await statusBarText(label, 'status.host');
      deepStrictEqual(
        {
          ours: facts
            .filter(each => each.source !== '')
            .map(each => each.message),
          core: facts
            .filter(each => each.source === '')
            .map(each => each.message),
          dialog: (await dialogOf(label)) !== undefined,
          unconnected: indicator.startsWith('Disconnected'),
        },
        {
          ours: [],
          core: [CORE_NO_RESOLVER],
          dialog: false,
          unconnected: true,
        },
        `${indicator}; ${JSON.stringify(facts)}`,
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
    }
  });

  it('F-6201 §1 step 2, F-6101 §12 (con6-linux-no-wsl): a wsl window on Linux ends as a handled failure with no progress, notification or dialog, and stays unconnected', async () => {
    const label = 'c6-linux-no-wsl';
    try {
      await openAddress(`vscode-remote://wsl+Ubuntu/home/user/${label}`, label);
      await waitFor(
        `the handled NotAvailable line of ${label}`,
        () => rendererLines(label).some(line => line.includes(HANDLED)),
        90_000,
      );
      const toasts = await toastsOnceSettled(label);
      const indicator = await statusBarText(label, 'status.host');
      deepStrictEqual(
        {
          toasts,
          dialog: (await dialogOf(label)) !== undefined,
          unconnected: indicator.startsWith('Disconnected'),
        },
        {toasts: [], dialog: false, unconnected: true},
        indicator,
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
    }
  });
});
