/**
 * @fileoverview What the rows of WSL windows on a Windows client share: the run's distros, a program run in one, its
 * state, the fixtures a row imports beside them, and the wait for a window with no folder to connect to a distro.
 */

import path from 'node:path';
import {type WslDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  inWindow,
  isOpen,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {statusBarText} from '../windows/renderer.ts';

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

/** The names of the distros that are running, from `wsl -l --running`. */
export function runningNames(): string[] {
  const result = runCommand('wsl.exe', ['-l', '--running', '--quiet']);
  return wslText(result.stdout)
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '');
}

/** Whether `distro` is running, from `wsl -l --running`. */
export function running(distro: string): boolean {
  return runningNames().includes(distro);
}

/**
 * Closes window `label`, writing why when it cannot. A window that is not open by its agent's events is left alone:
 * one that reloaded into a WSL window on Windows keeps its old name, deactivated, beside the new one.
 */
export async function closedQuietly(label: string): Promise<void> {
  if (!isOpen(label)) {
    return;
  }
  await closeWindow(label).catch((caught: unknown) => {
    console.log(
      `closing window ${label} failed: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  });
}

/** The start of the names of the run's own distros: the installer's prefix and the run's id. */
export function runPrefix(): string {
  const {wsl2} = distros();
  return wsl2.slice(0, wsl2.length - 'wsl2'.length);
}

/**
 * Registers `name` as a WSL 2 distro from the run's Alpine root file system, in a folder of the run, and gives the
 * step that unregisters it again.
 */
export function importedFixture(name: string): () => void {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'wsl');
  const imported = runCommand('wsl.exe', [
    '--import',
    name,
    path.join(folder, `fixture-${name}`),
    path.join(folder, 'alpine-minirootfs.tar.gz'),
    '--version',
    '2',
  ]);
  if (imported.status !== 0) {
    throw new Error(
      `wsl.exe --import ${name} exited ${String(imported.status)}: ${wslText(`${imported.stdout}${imported.stderr}`)}`,
    );
  }
  return () => {
    runCommand('wsl.exe', ['--unregister', name]);
  };
}

/** The longest remote indicator label core draws whole; a longer one is cut there and ends in an ellipsis. */
const INDICATOR_LABEL_LENGTH = 40;

/** The remote indicator's text for `distro` as core draws it: `WSL: <distro>`, cut to its label length. */
export function indicatorFor(distro: string): string {
  const label = `WSL: ${distro}`;
  return label.length <= INDICATOR_LABEL_LENGTH
    ? label
    : `${label.slice(0, INDICATOR_LABEL_LENGTH)}…`;
}

/** The remote indicator's text of window `name`, without its icon. */
export async function indicatorOf(name: string): Promise<string> {
  return statusBarText(name, 'status.host').catch(() => '');
}

/**
 * Waits until window `name`, which has no folder, is connected to `distro`: a file it writes through the distro's
 * remote address reaches the distro, and its indicator names the distro.
 */
export async function connectedEmpty(
  name: string,
  distro: string,
  milliseconds: number,
): Promise<void> {
  const token = `${name}-${String(Date.now())}`;
  const file = `/tmp/${token}`;
  await waitFor(
    `window ${name} to connect to ${distro}`,
    async () => {
      try {
        await inWindow(
          name,
          'acceptance.agent.writeFile',
          `vscode-remote://wsl+${distro}${file}`,
          token,
        );
        return (
          inDistro(distro, 'cat', file) === token &&
          (await indicatorOf(name)).includes(indicatorFor(distro))
        );
      } catch {
        return false;
      }
    },
    milliseconds,
  );
}
