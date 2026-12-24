import {deepStrictEqual} from 'node:assert';
import {rmSync} from 'node:fs';
import path from 'node:path';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  inWindow,
  nextEmptyWindow,
  reloadWindow,
  rendererLines,
  variable,
  waitFor,
  windowEvents,
} from '../windows/harness.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  windowTitle,
  dialogOf,
  extensionsViewSections,
  statusItem,
  toastFacts,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  CONNECT_MILLISECONDS,
  connectedTo,
  folderIn,
} from './wsl-connect-support.ts';
import {folderRead, unknownNotices, wslLogOf} from './wsl-rows.ts';
import {
  closedQuietly,
  distros,
  indicatorFor,
  inDistro,
  running,
  terminate,
} from './wsl-windows-support.ts';
import {handledResolves, resolveErrorsOf} from '../windows/resolve-errors.ts';

/** The words core's reconnectBox has when the connection of a window cannot be taken up again. */
const BOX_DETAILS = 'Cannot reconnect. Please reload the window.';

/** How long core retries before it gives up and shows its reconnectBox, at most. */
const RECONNECT_MILLISECONDS = 300_000;

/** The distro `wsl.exe` was asked to start the server in, with its pids: those of the server's main script. */
function serverPids(distro: string): string {
  return inDistro(distro, 'sh', '-c', 'pgrep -f server-main.js || true');
}

/** Runs `wsl.exe` with `args` and fails with what it printed when it does not end well. */
function wslChecked(...wslArguments: string[]): void {
  const result = runCommand('wsl.exe', wslArguments);
  if (result.status !== 0) {
    throw new Error(
      `wsl.exe ${wslArguments.join(' ')} exited ${String(result.status)}: ${wslText(`${result.stdout}${result.stderr}`)}`,
    );
  }
}

/**
 * A distro of the run's own, copied from the Ubuntu two and registered under a name the run's sweep finds again; its
 * `remove` unregisters it (it may be gone already) and deletes the archive and the folder.
 */
function goneDistro(): {name: string; remove: () => void} {
  const {wsl2, ubuntu2} = distros();
  const name = wsl2.replace(/-wsl2$/u, '-gone');
  const archive = path.join(variable('HARNESS_RUN_FOLDER'), 'gone.tar');
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'gone');
  function remove(): void {
    runCommand('wsl.exe', ['--unregister', name]);
    rmSync(archive, {force: true});
    rmSync(folder, {force: true, recursive: true});
  }
  try {
    terminate(ubuntu2);
    wslChecked('--export', ubuntu2, archive);
    wslChecked('--import', name, folder, archive, '--version', '2');
  } catch (caught) {
    remove();
    throw caught;
  }
  return {name, remove};
}

/** Opens `folder` of `distro` in a window named `label` (the folder's last part) and waits until it is connected. */
async function connectedWindow(
  distro: string,
  folder: string,
  label: string,
): Promise<void> {
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    `vscode-remote://wsl+${distro}${folder}`,
  );
  await waitFor(
    `window ${label} to activate its agent`,
    () => windowEvents(label).some(each => each.event === 'activated'),
    CONNECT_MILLISECONDS,
  );
  await connectedTo(label, `wsl+${distro}`);
}

/** What the title of the progress of a WSL connect starts with: a progress toast is not a notice. */
const PROGRESS_TITLE = 'Starting VS Code in WSL (';

/** What the sampling of a window while core retries kept. */
interface Observed {
  /** The messages of the toasts shown but the connect's progress, whatever their source (a toast's source is not in its DOM on Windows). */
  toasts: string[];
  /** The dialogs that are not core's reconnectBox. */
  strays: string[];
  /** The remote indicator's text each time it changed, with the seconds since the sampling began. */
  indicators: string[];
  /** Whether the title and the Extensions view's section kept the suffix at every sample. */
  suffixKept: boolean;
  /** Whether core's reconnectBox showed. */
  reconnectBox: boolean;
}

/**
 * Samples window `label` every 500 ms until core's reconnectBox shows, for up to `milliseconds`, and then for `after` more
 * milliseconds: the toasts shown, the dialogs of any other kind, the indicator and, when `suffix` names a
 * distro, whether the title and the Extensions view's section carry its suffix.
 */
async function observed(
  label: string,
  milliseconds: number,
  after: number,
  suffix?: string,
): Promise<Observed> {
  const seen: Observed = {
    toasts: [],
    strays: [],
    indicators: [],
    suffixKept: true,
    reconnectBox: false,
  };
  const started = Date.now();
  let boxAt: number | undefined;
  while (Date.now() - started < milliseconds) {
    for (const fact of await toastFacts(label).catch(() => [])) {
      if (
        !fact.message.startsWith(PROGRESS_TITLE) &&
        !seen.toasts.includes(fact.message)
      ) {
        seen.toasts.push(fact.message);
      }
    }
    const dialog = await dialogOf(label).catch(() => undefined);
    if (dialog?.details === BOX_DETAILS) {
      boxAt ??= Date.now();
      seen.reconnectBox = true;
    } else if (dialog !== undefined) {
      seen.strays.push(JSON.stringify(dialog));
    }
    const text = (await statusItem(label, 'status.host').catch(() => undefined))
      ?.text;
    if (
      text !== undefined &&
      seen.indicators.at(-1)?.split(' ').slice(1).join(' ') !== text
    ) {
      seen.indicators.push(
        `${String(Math.round((Date.now() - started) / 1000))} ${text}`,
      );
    }
    if (suffix !== undefined) {
      const title = await windowTitle(label).catch(() => '');
      const sections = await extensionsViewSections(label).catch(() => []);
      seen.suffixKept &&=
        title.includes(`WSL: ${suffix}`) &&
        sections.some(section => section.title.includes(`WSL: ${suffix}`));
    }
    if (boxAt !== undefined && Date.now() - boxAt >= after) {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return seen;
}

/** Core's reconnectBox as a window shows it: its words and the buttons in the order of the platform. */
const RECONNECT_DIALOG = {
  message: '',
  details: BOX_DETAILS,
  buttons: coreButtons(['Cancel', 'Reload Window']),
};

/**
 * Whether core's renderer log of window `label` has, within `milliseconds`, resolve errors after the first `skip`, every
 * one a handled NotAvailable: a wait that ends is a `false` for the row to compare, not an error.
 */
function handledLine(
  label: string,
  milliseconds: number,
  skip = 0,
): Promise<boolean> {
  return waitFor(
    `the handled NotAvailable line of ${label}`,
    () => handledResolves(rendererLines(label), skip),
    milliseconds,
  ).then(
    () => true,
    () => false,
  );
}

/** The lines of the WSL log of window `label` that tell of a download. */
async function downloadsOf(label: string): Promise<string[]> {
  return (await wslLogOf(label)).filter(line => line.includes('Download'));
}

describe('the WSL window whose distro goes while it is connected (card #5543)', function () {
  this.timeout(1_200_000);

  it('F-6201 AC-16, AC-32 (con6-terminated): a terminated distro makes core ask to reload, the resolver raises no notice or dialog of its own and starts the server again with no download, and Reload Window connects, and so does Close Remote Connection and a new connect', async () => {
    const {ubuntu2} = distros();
    const label = 'c6-terminated';
    const folder = folderIn(ubuntu2, label);
    const authority = `wsl+${ubuntu2}`;
    let current = label;
    try {
      await connectedWindow(ubuntu2, folder, label);
      const before = {
        server: serverPids(ubuntu2) !== '',
        downloads: (await downloadsOf(label)).length,
      };
      terminate(ubuntu2);
      const first = await observed(label, RECONNECT_MILLISECONDS, 3000);
      const reconnectBox = first.reconnectBox
        ? await waitForDialog(label, 5000).catch(() => undefined)
        : undefined;
      if (reconnectBox !== undefined) {
        await answerDialog(label, 'Reload Window');
      }
      await connectedTo(label, authority);
      const read = await folderRead(label);
      const afterReload = {
        read,
        running: running(ubuntu2),
        server: serverPids(ubuntu2) !== '',
        downloads: (await downloadsOf(label)).length,
      };
      terminate(ubuntu2);
      const second = await observed(label, RECONNECT_MILLISECONDS, 3000);
      if (second.reconnectBox) {
        await answerDialog(label, 'Cancel');
      }
      const empty = await nextEmptyWindow(() =>
        inWindow(label, 'workbench.action.remote.close'),
      );
      await closedQuietly(empty);
      current = label;
      await connectedWindow(ubuntu2, folder, label);
      deepStrictEqual(
        {
          first: [first.toasts, first.strays, first.reconnectBox],
          reconnectBox:
            reconnectBox === undefined ? undefined : {...reconnectBox},
          before,
          afterReload: {
            ...afterReload,
            downloads: afterReload.downloads - before.downloads,
          },
          second: [second.toasts, second.strays, second.reconnectBox],
          again: await folderRead(current),
        },
        {
          first: [[], [], true],
          reconnectBox: RECONNECT_DIALOG,
          before: {server: true, downloads: before.downloads},
          afterReload: {
            read: 'read',
            running: true,
            server: true,
            downloads: 0,
          },
          second: [[], [], true],
          again: 'read',
        },
        JSON.stringify([first.indicators, second.indicators]),
      );
    } finally {
      await closedQuietly(current);
    }
  });

  it('F-6201 AC-17 (con6-unregistered): reloading the window of a distro that was unregistered shows "Unknown distro: <name>" with no button and no dialog', async () => {
    const gone = goneDistro();
    const label = 'c6-unregistered';
    try {
      const folder = folderIn(gone.name, label);
      await connectedWindow(gone.name, folder, label);
      wslChecked('--unregister', gone.name);
      await reloadWindow(label);
      deepStrictEqual(
        [await unknownNotices(label), (await dialogOf(label)) !== undefined],
        [[{message: `Unknown distro: ${gone.name}`, buttons: 0}], false],
      );
    } finally {
      await closedQuietly(label);
      gone.remove();
    }
  });

  it('F-6201 AC-33 (con6-removed-held): a distro removed under a connected window makes core show its reconnectBox with no notice of ours, and Reload Window ends in the unknown-distro notice and the handled NotAvailable', async () => {
    const gone = goneDistro();
    const label = 'c6-removed-held';
    try {
      const folder = folderIn(gone.name, label);
      await connectedWindow(gone.name, folder, label);
      wslChecked('--unregister', gone.name);
      const held = await observed(label, RECONNECT_MILLISECONDS, 3000);
      const reconnectBox = await waitForDialog(label, 10_000).catch(
        () => undefined,
      );
      const before = resolveErrorsOf(rendererLines(label));
      const handledBefore = before.some(each => each.detail === true);
      await answerDialog(label, 'Reload Window').catch(() => undefined);
      const notices = await unknownNotices(label);
      const handledAfterReload = await handledLine(
        label,
        90_000,
        before.length,
      );
      deepStrictEqual(
        {
          held: [
            held.toasts.filter(message => message.startsWith('Unknown distro')),
            held.strays,
            held.reconnectBox,
          ],
          reconnectBox:
            reconnectBox === undefined ? undefined : {...reconnectBox},
          handledBefore,
          handledAfterReload,
          notices,
          dialog: (await dialogOf(label)) !== undefined,
        },
        {
          held: [[], [], true],
          reconnectBox: RECONNECT_DIALOG,
          handledBefore: false,
          handledAfterReload: true,
          notices: [{message: `Unknown distro: ${gone.name}`, buttons: 0}],
          dialog: false,
        },
        `${held.indicators.join('\n')}\n${JSON.stringify(rendererLines(label).slice(-25))}`,
      );
    } finally {
      await closedQuietly(label);
      gone.remove();
    }
  });

  it('F-6201 AC-31 (con6-unknown-handled): an authority naming an unregistered distro ends the resolve as a handled NotAvailable, core adds no prompt of its own, and only the extension’s unknown-distro notice shows', async () => {
    const label = 'c6-handled';
    const typed = 'no-such-distro';
    try {
      await openAddress(
        `vscode-remote://wsl+${typed}/home/user/${label}`,
        label,
      );
      const arrived = await handledLine(label, 120_000);
      await unknownNotices(label);
      const facts = await toastFacts(label);
      deepStrictEqual(
        {
          toasts: facts.map(each => ({
            message: each.message,
            buttons: each.buttons.length,
          })),
          handledLine: arrived,
          handled: handledResolves(rendererLines(label)),
          dialog: (await dialogOf(label)) !== undefined,
        },
        {
          toasts: [{message: `Unknown distro: ${typed}`, buttons: 0}],
          handledLine: true,
          handled: true,
          dialog: false,
        },
        `${JSON.stringify(facts)}\n${JSON.stringify(rendererLines(label).slice(-25))}`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6205 AC-18 (con6-break-indicator): while core retries a broken connection the indicator reads Reconnecting to WSL: <distro>..., once it gives up Disconnected from WSL: <distro>, and the title and the Extensions section keep the suffix', async () => {
    const {ubuntu2} = distros();
    const label = 'c6-break-indicator';
    const folder = folderIn(ubuntu2, label);
    try {
      await connectedWindow(ubuntu2, folder, label);
      await inWindow(label, 'workbench.view.extensions');
      const sectionBefore = await waitFor(
        `the Extensions section of WSL: ${ubuntu2}`,
        async () =>
          (await extensionsViewSections(label)).some(section =>
            section.title.includes(`WSL: ${ubuntu2}`),
          ),
        60_000,
      ).then(
        () => true,
        () => false,
      );
      terminate(ubuntu2);
      const seen = await observed(
        label,
        RECONNECT_MILLISECONDS,
        10_000,
        ubuntu2,
      );
      const final = (await statusItem(label, 'status.host')).text;
      deepStrictEqual(
        {
          sectionBefore,
          reconnecting: seen.indicators.some(each =>
            each.includes(`Reconnecting to ${indicatorFor(ubuntu2)}...`),
          ),
          disconnected: final.includes(
            `Disconnected from ${indicatorFor(ubuntu2)}`,
          ),
          suffixKept: seen.suffixKept,
          reconnectBox: seen.reconnectBox,
        },
        {
          sectionBefore: true,
          reconnecting: true,
          disconnected: true,
          suffixKept: true,
          reconnectBox: true,
        },
        `${seen.indicators.join('\n')}\n${final}`,
      );
    } finally {
      await closedQuietly(label);
    }
  });
});
