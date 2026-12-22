import {deepStrictEqual} from 'node:assert';
import {closeWindow, rendererLines, waitFor} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {setWorkspaceTrust} from '../windows/trust-setting.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {
  dialogOf,
  pageText,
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

/** What window `label` shows once its resolve of `address` has ended as a handled failure of the WSL resolver. */
async function handledEnd(
  address: string,
  label: string,
): Promise<Record<string, unknown>> {
  await openAddress(address, label);
  await waitFor(
    `the handled NotAvailable line of ${label}`,
    () => rendererLines(label).some(line => line.includes(HANDLED)),
    90_000,
  );
  const toasts = await toastsOnceSettled(label);
  const indicator = await statusBarText(label, 'status.host');
  return {
    toasts,
    dialog: (await dialogOf(label)) !== undefined,
    unconnected: indicator.startsWith('Disconnected'),
    restricted: (await pageText(label)).includes('Restricted Mode'),
  };
}

describe('the WSL connect where WSL cannot run (card #5226)', function () {
  this.timeout(300_000);

  it('F-6201 AC-19 (con6-bad-outer-part): an authority whose outer part no installed resolver handles shows no notification or dialog of ours, and the window stays unconnected; core’s own notice that no extension resolves the outer is core’s', async () => {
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

  it('brief-wsl-connect §1 step 2 (con6-linux-no-wsl): a wsl window on Linux ends as a handled failure with no progress, notification or dialog, and stays unconnected', async () => {
    const label = 'c6-linux-no-wsl';
    try {
      deepStrictEqual(
        await handledEnd(
          `vscode-remote://wsl+Ubuntu/home/user/${label}`,
          label,
        ),
        {toasts: [], dialog: false, unconnected: true, restricted: false},
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
    }
  });

  it('F-6201 AC-19 (con6-bare-outer-part): an outer part that is a bare name reaches the WSL resolver, which refuses it as handled: no notification or dialog of anyone’s, and the window stays unconnected', async () => {
    const label = 'c6-bare-outer';
    try {
      await setWorkspaceTrust(false);
      deepStrictEqual(
        await handledEnd(
          `vscode-remote://wsl+Ubuntu@name/home/user/${label}`,
          label,
        ),
        {toasts: [], dialog: false, unconnected: true, restricted: false},
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
      await setWorkspaceTrust(undefined);
    }
  });

  it('F-6201 AC-19 (con6-bare-outer-restricted-part): with workspace trust on and no startup prompt, an outer part that is a bare name still reaches the WSL resolver, which refuses it as handled: no notification or dialog of anyone’s, the window stays unconnected and never enters Restricted Mode, since trust is settled only after a resolve', async () => {
    const label = 'c6-bare-outer-restricted';
    try {
      await setWorkspaceTrust(true);
      await setUserSetting('security.workspace.trust.startupPrompt', 'never');
      deepStrictEqual(
        await handledEnd(
          `vscode-remote://wsl+Ubuntu@name/home/user/${label}`,
          label,
        ),
        {toasts: [], dialog: false, unconnected: true, restricted: false},
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
      await setUserSetting('security.workspace.trust.startupPrompt', undefined);
      await setWorkspaceTrust(undefined);
    }
  });
});
