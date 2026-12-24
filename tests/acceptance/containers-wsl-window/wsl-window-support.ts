/**
 * @fileoverview What the rows of the launch `containers-wsl-window` share: a folder of the engine distro whose
 * devcontainer build fails, a Remote - WSL window on it, and the failure dialog its reopen shows.
 */

import path from 'node:path';
import {DISTRO, inDistro as dockerInDistro} from '../windows/distro-engine.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {
  closeWindow,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {waitForDialog} from '../windows/renderer.ts';
import {
  indicatorFor,
  indicatorOf,
  inDistro,
} from '../wsl/wsl-windows-support.ts';

/** How long a Remote - WSL window may take to connect: a fresh one downloads and installs the server in the distro. */
const CONNECT_MILLISECONDS = 300_000;
/** How long the failed build may take to show its dialog. */
const DIALOG_MILLISECONDS = 300_000;

/** The folder `name` of the distro, with a configuration whose container cannot be created. */
export function failingFolder(name: string): string {
  const folder = `/tmp/${name}`;
  const configuration = Buffer.from(
    JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: [...runLabelArguments(), '--no-such-flag'],
    }),
  ).toString('base64');
  inDistro(DISTRO, 'rm', '-rf', folder);
  inDistro(DISTRO, 'mkdir', '-p', `${folder}/.devcontainer`);
  inDistro(
    DISTRO,
    'sh',
    '-c',
    `echo ${configuration} | base64 -d > ${folder}/.devcontainer/devcontainer.json`,
  );
  return folder;
}

/** The path of the configuration of `folder` in the distro. */
export function configurationOf(folder: string): string {
  return `${folder}/.devcontainer/devcontainer.json`;
}

/** Opens `folder` of the distro in a Remote - WSL window named by its last part and waits until its indicator names the distro; gives the window's name. */
export async function wslWindow(folder: string): Promise<string> {
  const name = path.posix.basename(folder);
  await openAddress(`vscode-remote://wsl+${DISTRO}${folder}`, name);
  await waitFor(
    `window ${name} to connect to ${DISTRO}`,
    async () => (await indicatorOf(name)).includes(indicatorFor(DISTRO)),
    CONNECT_MILLISECONDS,
  );
  return name;
}

/** Opens `folder` in a Remote - WSL window, starts Reopen in Container, and waits for the failure dialog; gives the window's name. */
export async function failedBuildWindow(folder: string): Promise<string> {
  const name = await wslWindow(folder);
  await reopenStarted(name);
  await waitForDialog(name, DIALOG_MILLISECONDS);
  return name;
}

/** A folder `name` of the distro with nothing in it. */
export function plainFolder(name: string): string {
  const folder = `/tmp/${name}`;
  inDistro(DISTRO, 'rm', '-rf', folder);
  inDistro(DISTRO, 'mkdir', '-p', folder);
  return folder;
}

/** Closes window `name` and removes the folder and the containers the build left in the distro. */
export async function removed(name: string, folder: string): Promise<void> {
  await closeWindow(name).catch(() => undefined);
  const containerIds = (await distroContainersOfPath(folder))
    .split('\n')
    .filter(Boolean);
  if (containerIds.length > 0) {
    await dockerInDistro('rm', '-f', ...containerIds);
  }
  inDistro(DISTRO, 'rm', '-rf', folder);
}

/** The containerIds of the distro's containers labelled with the distro folder `folder`, whose label is its `\\wsl.localhost` form. */
function distroContainersOfPath(folder: string): Promise<string> {
  return dockerInDistro(
    'ps',
    '-a',
    '-q',
    '--filter',
    `label=devcontainer.local_folder=\\\\wsl.localhost\\${DISTRO}${folder.replaceAll('/', '\\')}`,
  );
}
