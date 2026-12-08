/**
 * @fileoverview What the clone rows read of the engine: the volumes and containers of a repository's clone, and their
 * removal.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {startInWindow, waitFor} from '../windows/harness.ts';
import {
  acceptQuickPick,
  answerDialog,
  dialogOf,
  quickPickOf,
  typeInQuickPick,
  watchQuickInput,
} from '../windows/renderer.ts';
import {extensionStateOf} from '../windows/global-state.ts';
import {CLONE_TRUST_KEY} from '../../../packages/remote-containers/src/volumes/clone-command.ts';

const execFileAsync = promisify(execFile);

/** The repository the rows clone: public, with a `.devcontainer/devcontainer.json`. */
export const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';

/** The repository's own name: the folder under `/workspaces`, and the window's. */
export const FOLDER = 'vscode-remote-try-node';

/** The lines `docker` prints for `argv`, without empty ones. */
export async function dockerLines(...argv: string[]): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.split('\n').filter(line => line !== '');
}

/** The volumes of the clone of `repository`, as `<name> <unique label>` lines. */
export function clonedVolumes(repository: string): Promise<string[]> {
  return dockerLines(
    'volume',
    'ls',
    '--filter',
    `label=vsch.local.repository=${repository}`,
    '--format',
    '{{.Name}} {{.Label "vsch.local.repository.unique"}}',
  );
}

/** The containers, in any state, that carry `label`, as their ids. */
export function containersWith(label: string): Promise<string[]> {
  return dockerLines('ps', '-a', '-q', '--filter', `label=${label}`);
}

/** Docker's words for a container whose removal another process already started, or that is already gone. */
const REMOVED_ELSEWHERE =
  /removal of container \S+ is already in progress|No such container/;

/**
 * Removes `containers`. One whose removal is already under way, or that is already gone, counts as removed once Docker
 * no longer lists it, so the volumes are free when this resolves.
 */
async function removeContainersOf(
  containers: readonly string[],
): Promise<void> {
  try {
    await execFileAsync('docker', ['rm', '-f', ...containers]);
  } catch (caught) {
    const stderr = String((caught as {stderr?: unknown}).stderr ?? caught);
    if (!REMOVED_ELSEWHERE.test(stderr)) {
      throw caught;
    }
  }
  await waitFor(
    "the clone's containers to be gone",
    async () =>
      (
        await Promise.all(
          containers.map(container =>
            dockerLines('ps', '-a', '-q', '--filter', `id=${container}`),
          ),
        )
      ).every(lines => lines.length === 0),
    60_000,
  );
}

/**
 * Removes what a clone of `repository` left: every container, in any state, that mounts one of its volumes or carries
 * one as its recovery label (its dev containers, its recovery container and any stopped one a row made with that
 * label), then its volumes.
 */
export async function removeClone(repository: string): Promise<void> {
  const volumes = (await clonedVolumes(repository)).map(line =>
    String(line.split(' ')[0]),
  );
  const containers = new Set(
    await containersWith(`vsch.local.repository=${repository}`),
  );
  for (const volume of volumes) {
    for (const container of [
      ...(await dockerLines('ps', '-a', '-q', '--filter', `volume=${volume}`)),
      ...(await containersWith(`vsch.local.volume=${volume}`)),
    ]) {
      containers.add(container);
    }
  }
  if (containers.size > 0) {
    await removeContainersOf([...containers]);
  }
  for (const volume of volumes) {
    await execFileAsync('docker', ['volume', 'rm', '-f', volume]);
  }
}

/** The text of the clone warning, which shows once in the profile. */
export const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** Whether the profile's global state already holds the clone warning's Got It record. */
export async function cloneWarningGiven(): Promise<boolean> {
  const entries = await extensionStateOf('remote-oss.remote-containers');
  return entries[CLONE_TRUST_KEY] === true;
}

/** The window a clone was started in, and how many quick inputs it had shown when the pick was accepted. */
export interface StartedClone {
  /** The name of the window the command ran in. */
  window: string;
  /** The mark to give `quickInputsSince` for the quick inputs the accepted pick leads to. */
  quickInputsMark: number;
  /** The placeholder of the pick that was accepted, which stays on screen for a moment after the accept. */
  pickPlaceholder: string;
}

/**
 * Runs the command in a new memory-folder window with `source` typed into its pick, giving the warning its Got It when
 * it shows (the first time in the profile). It gives the window, and the mark of its quick inputs taken with the pick open.
 */
export async function startClone(source: string): Promise<StartedClone> {
  const local = await openMemoryWindow();
  await startInWindow(local, 'remote-containers.openRepositoryInUniqueVolume');
  await waitFor(
    'the clone warning or the source pick',
    async () =>
      (await dialogOf(local)) !== undefined ||
      (await quickPickOf(local)) !== undefined,
    60_000,
  );
  if ((await dialogOf(local))?.message === CLONE_WARNING) {
    await answerDialog(local, 'Got It');
  }
  await watchQuickInput(local);
  await typeInQuickPick(local, source);
  const quickInputsMark = await watchQuickInput(local);
  const pickPlaceholder = (await quickPickOf(local))?.placeholder ?? '';
  await acceptQuickPick(local);
  return {window: local, quickInputsMark, pickPlaceholder};
}

/** The bootstrap containers, in any state, by the image they run. */
export function bootstrapContainers(): Promise<string[]> {
  return dockerLines(
    'ps',
    '-a',
    '-q',
    '--filter',
    'ancestor=vsc-volume-bootstrap:latest',
  );
}

/** The name of the one volume the clone of `repository` made. */
export async function volumeOf(repository: string): Promise<string> {
  return String((await clonedVolumes(repository))[0]?.split(' ')[0]);
}
