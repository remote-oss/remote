/**
 * @fileoverview What the clone rows read of the engine: the volumes and containers of a repository's clone, and their
 * removal.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {waitFor, windowEvents} from '../windows/harness.ts';
import {
  CLONE_WARNING,
  type StartedClone,
  startCloneIn,
} from '../windows/clone-start.ts';
import {
  dialogOf,
  notificationLinks,
  notificationProgress,
  statusBarText,
  titlesSeen,
  toastsSeen,
  watchTitles,
  watchToasts,
  windowTitle,
} from '../windows/renderer.ts';
import {extensionStateOf} from '../windows/global-state.ts';
import {CLONE_TRUST_KEY} from '../../../packages/remote-containers/src/volumes/clone-command.ts';

const execFileAsync = promisify(execFile);

export {CLONE_WARNING, type StartedClone};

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

/** The recovery containers of `volume`, in any state, as ids. */
export function recoveryContainers(volume: string): Promise<string[]> {
  return containersWith(`vsch.local.volume=${volume}`);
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

/** Whether the profile's global state already holds the clone warning's Got It record. */
export async function cloneWarningGiven(): Promise<boolean> {
  const entries = await extensionStateOf('remote-oss.remote-containers');
  return entries[CLONE_TRUST_KEY] === true;
}

/**
 * Runs the command in a new memory-folder window with `source` typed into its pick, giving the warning its Got It when
 * it shows (the first time in the profile). It gives the window, and the mark of its quick inputs taken with the pick open.
 */
export async function startClone(source: string): Promise<StartedClone> {
  return startCloneIn(await openMemoryWindow(), source);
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

/** What a window shows while it reloads and connects: its titles, indicators, connecting messages, link and dialogs. */
export interface Sampled {
  titles: string[];
  hosts: string[];
  /** The messages of the connecting toast, each kind sorted, as the page recorded them when it drew them. */
  messages: string[];
  /** Each state of the connecting toast as the page drew it, in order, as `message | bar`. */
  bars: string[];
  links: string[];
  dialogs: string[];
}

/**
 * Samples window `name` every 80 ms, with a recorder in its page for the connecting toast and the titles, until the
 * returned function is called, which reads the title and the status bar label of the window once more and gives what it
 * saw, each kind sorted.
 */
export function sampledWindow(name: string): () => Promise<Sampled> {
  const titles = new Set<string>();
  const hosts = new Set<string>();
  const links = new Set<string>();
  const dialogs = new Set<string>();
  const watch = {done: false};
  const sampling = (async () => {
    while (!watch.done) {
      await watchToasts(name, 'Connecting to Dev Container').catch(
        () => undefined,
      );
      await watchTitles(name).catch(() => undefined);
      titles.add(await windowTitle(name).catch(() => ''));
      hosts.add(await statusBarText(name, 'status.host').catch(() => ''));
      const toast = await notificationProgress(
        name,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        if (toast.message.endsWith(': Cloning Repository')) {
          links.add(
            JSON.stringify(
              await notificationLinks(
                name,
                'Connecting to Dev Container',
              ).catch(() => []),
            ),
          );
        }
      }
      const dialog = await dialogOf(name).catch(() => undefined);
      if (dialog !== undefined) {
        dialogs.add(dialog.message);
      }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  return async () => {
    watch.done = true;
    await sampling;
    const bars = await toastsSeen(name).catch(() => []);
    for (const title of await titlesSeen(name).catch(() => [])) {
      titles.add(title);
    }
    // A loop that was past its reads when the connect ended has not seen the final title and label: once more, now.
    titles.add(await windowTitle(name).catch(() => ''));
    hosts.add(await statusBarText(name, 'status.host').catch(() => ''));
    titles.delete('');
    hosts.delete('');
    return {
      titles: [...titles].sort(),
      hosts: [...hosts].sort(),
      messages: [
        ...new Set(bars.map(state => state.split(' | ')[0] ?? '')),
      ].sort(),
      bars,
      links: [...links],
      dialogs: [...dialogs],
    };
  };
}

/** How many times the extension host of window `name` has activated or deactivated, which a reload does. */
export function lifecycleOf(name: string): number {
  return windowEvents(name).filter(
    each => each.event === 'activated' || each.event === 'deactivated',
  ).length;
}
