import {type WslDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  editorProduct,
  inWindow,
  RESOLVING_INDICATOR,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {
  pageAddresses,
  statusBarText,
  toastsSeenAt,
  watchToastsAt,
} from '../windows/renderer.ts';

/** How long a connect may take: a fresh one downloads and installs the server in the distro. */
export const CONNECT_MILLISECONDS = 300_000;

/** The run's distros, by role. */
export function distros(): WslDistros {
  return JSON.parse(variable('HARNESS_WSL_DISTROS')) as WslDistros;
}

/** Runs `command` in `distro` as its default user and gives what it printed, as plain text. */
export function inDistro(distro: string, ...command: string[]): string {
  const result = runCommand('wsl.exe', ['-d', distro, '--exec', ...command]);
  if (result.status !== 0) {
    throw new Error(
      `wsl.exe -d ${distro} ${command.join(' ')} exited ${String(result.status)}: ${wslText(`${result.stdout}${result.stderr}`)}`,
    );
  }
  return wslText(result.stdout).trim();
}

/** A folder `label` in the home of `distro`'s user, made fresh. */
export function folderIn(distro: string, label: string): string {
  const folder = `/home/${distros().user}/${label}`;
  inDistro(distro, 'mkdir', '-p', folder);
  return folder;
}

/** The progress title of a connect to `distro`. */
export function titleOf(distro: string): string {
  return `Starting VS Code in WSL (${distro})`;
}

/**
 * The authority of the remote window whose first folder is `folder`, as the editor writes a folder's address: the
 * authority percent-encoded and in lower case. None for a folder that is not remote.
 */
function folderAuthorityOf(folder: string | undefined): string | undefined {
  const match = /^vscode-remote:\/\/([^/]+)/.exec(folder ?? '');
  return match === null ? undefined : decodeURIComponent(match[1] ?? '');
}

/**
 * Waits until window `name` is connected to `authority`: its folder is on that authority, and its remote indicator no
 * longer reads that it is opening. The folder's address names the authority, since only Remote - SSH reports a
 * window's authority to the harness.
 */
export async function connectedTo(
  name: string,
  authority: string,
): Promise<string> {
  let indicator = '';
  await waitFor(
    `window ${name} to connect to ${authority}`,
    async () => {
      const state = await windowState(name);
      if (
        state.remoteName !== 'wsl' ||
        folderAuthorityOf(state.folders[0])?.toLowerCase() !==
          authority.toLowerCase()
      ) {
        return false;
      }
      indicator = await statusBarText(name, 'status.host').catch(() => '');
      return indicator !== '' && indicator !== RESOLVING_INDICATOR;
    },
    CONNECT_MILLISECONDS,
  );
  return indicator;
}

/** A line of a page's toast record, `message | bar`, as a stage: `message [bar]`. */
function stageOf(recorded: string): string {
  return recorded.replace(/ \| ([^|]*)$/u, ' [$1]');
}

/**
 * Opens `folder` of the distro the authority names as `authorityName` in a window named `label`, and waits for it to
 * connect; gives the indicator's text and each state of every toast the window showed, as `message [bar]`. A window
 * takes its name only once its resolve is over, so the record starts in the one page the open added, as soon as it is
 * there, and is read every round, so a state gone before a round, and a record a reload drops, are both kept.
 */
export async function connectWatched(
  authorityName: string,
  distro: string,
  folder: string,
  label: string,
): Promise<{indicator: string; stages: string[]; seconds: number}> {
  const authority = `wsl+${authorityName}`;
  const stages = new Set<string>();
  const started = Date.now();
  const gate = {done: false};
  const misses: string[] = [];
  const watched: number[] = [];
  const pagesBefore = await pageAddresses();
  let page: string | undefined;
  async function recorded(): Promise<void> {
    if (page === undefined) {
      const fresh = (await pageAddresses()).filter(
        address => !pagesBefore.includes(address),
      );
      if (fresh.length !== 1) {
        return;
      }
      page = fresh[0];
      watched.push((Date.now() - started) / 1000);
    }
    if (page === undefined) {
      return;
    }
    await watchToastsAt(page, '');
    for (const each of await toastsSeenAt(page)) {
      stages.add(stageOf(each));
    }
  }
  function missed(caught: unknown): void {
    if (misses.length === 0) {
      misses.push(caught instanceof Error ? caught.message : String(caught));
    }
  }
  const sampler = (async () => {
    while (!gate.done) {
      await recorded().catch(missed);
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  try {
    await inWindow(
      'local',
      'acceptance.agent.openWindow',
      `vscode-remote://${authority}${folder}`,
    );
    // A window's agent starts once its resolve is over, and a fresh server install takes minutes.
    await waitFor(
      `window ${label} to activate its agent`,
      () => windowEvents(label).some(each => each.event === 'activated'),
      CONNECT_MILLISECONDS,
    );
    const indicator = await connectedTo(label, authority);
    await recorded().catch(missed);
    console.log(
      `${label}: ${JSON.stringify({
        distro,
        stages: [...stages],
        firstMiss: misses[0] ?? null,
        watchedAfterSeconds: watched[0] ?? null,
        connectedAfterSeconds: (Date.now() - started) / 1000,
      })}`,
    );
    return {
      indicator,
      stages: [...stages],
      seconds: (Date.now() - started) / 1000,
    };
  } finally {
    gate.done = true;
    await sampler;
  }
}

/**
 * Closes window `label` at the end of a row without hiding a failed close: a window left open keeps its lease on the
 * distro's proxy, which the next row would join.
 */
export async function closedQuietly(label: string): Promise<void> {
  await closeWindow(label).catch((caught: unknown) => {
    console.log(
      `closing window ${label} failed: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  });
}

/** Stops `distro`, as `wsl --terminate` does. */
export function terminate(distro: string): void {
  runCommand('wsl.exe', ['--terminate', distro]);
}

/** The folder of the server of the editor’s commit in a distro of the run. */
export function serverFolderOf(): string {
  const {serverDataFolderName, commit} = editorProduct();
  return `/home/${distros().user}/${serverDataFolderName}/bin/${commit}`;
}
