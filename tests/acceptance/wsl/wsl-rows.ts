import {type WslDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  RESOLVING_INDICATOR,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {statusBarText, toastFacts} from '../windows/renderer.ts';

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

/** Stops `distro`, as `wsl --terminate` does. */
export function terminate(distro: string): void {
  runCommand('wsl.exe', ['--terminate', distro]);
}

/** Whether `distro` is running, from `wsl -l --running`. */
export function running(distro: string): boolean {
  const result = runCommand('wsl.exe', ['-l', '--running', '--quiet']);
  return wslText(result.stdout)
    .split(/\r?\n/u)
    .map(line => line.trim())
    .includes(distro);
}

/** A folder `label` in the home of `distro`'s user, made fresh. */
export function folderIn(distro: string, label: string): string {
  const folder = `/home/${distros().user}/${label}`;
  inDistro(distro, 'mkdir', '-p', folder);
  return folder;
}

/**
 * The authority of the remote window whose first folder is `folder`, as the editor writes a folder's address: the
 * authority percent-encoded and in lower case. None for a folder that is not remote.
 */
export function folderAuthorityOf(
  folder: string | undefined,
): string | undefined {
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

/** The unknown-distro notices window `label` shows, with their button counts, once one is there. */
export async function unknownNotices(
  label: string,
): Promise<Array<{message: string; buttons: number}>> {
  let facts: Array<{message: string; buttons: number}> = [];
  await waitFor(
    `the unknown-distro notice in ${label}`,
    async () => {
      facts = (await toastFacts(label).catch(() => []))
        .filter(each => each.message.startsWith('Unknown distro'))
        .map(each => ({message: each.message, buttons: each.buttons.length}));
      return facts.length > 0;
    },
    120_000,
  );
  return facts;
}
