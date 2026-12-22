import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  rendererLines,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {
  dialogOf,
  statusBarText,
  toastsOnceSettled,
} from '../windows/renderer.ts';

/** Core's renderer line for a resolve that ended in a handled NotAvailable. */
const HANDLED = 'returned an error {"code":"NotAvailable","detail":true}';

describe('the WSL connect where WSL cannot run (card #5226)', function () {
  this.timeout(300_000);

  it('F-6201 AC-19 (con6-bad-outer): an authority whose outer part no installed resolver handles shows no notification or dialog, and the window stays unconnected', async () => {
    const label = 'c6-bad-outer';
    try {
      await openAddress(
        `vscode-remote://wsl+Ubuntu@no-such-family+host/home/user/${label}`,
        label,
      );
      const toasts = await toastsOnceSettled(label);
      deepStrictEqual(
        {
          toasts,
          dialog: (await dialogOf(label)) !== undefined,
          authority: (await windowState(label)).remoteAuthority,
        },
        {
          toasts: [],
          dialog: false,
          authority: 'wsl+Ubuntu@no-such-family+host',
        },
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
