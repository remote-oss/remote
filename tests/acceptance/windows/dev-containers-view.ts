/**
 * @fileoverview What the rows on the Dev Containers view of the Remote Explorer share: its name and a wait for its
 * rows.
 */

import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  inWindow,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from './harness.ts';
import {
  dialogKindOf,
  rowContextMenu,
  rowDetails,
  type RowDetails,
  rowMenuAction,
  waitForDialog,
} from './renderer.ts';
import {editorFolderOf} from './editor-folder.ts';
import {scriptProgram} from './script-program.ts';

/** The name of the view. */
export const VIEW = 'Dev Containers';

/**
 * Opens the Remote Explorer in window `name` again on every look, since a window whose agent reports while it is still
 * starting may not have it ready for the first command, and waits until the view has rows that `ready` accepts. With
 * `refreshed` it also asks the view to read again: another window's change of the folder history is no Docker event.
 */
export async function rowsOfOpenedView(
  name: string,
  ready: (rows: RowDetails[]) => boolean,
  milliseconds = 120_000,
  refreshed = false,
): Promise<RowDetails[]> {
  let shown: RowDetails[] = [];
  try {
    await waitFor(
      `the rows of ${VIEW} in window ${name}, the Remote Explorer opened`,
      async () => {
        try {
          await inWindow(name, 'workbench.view.remote');
          if (refreshed) {
            await inWindow(name, 'remote-containers.explorerTargetsRefresh');
          }
          shown = (await rowDetails(name, VIEW)) ?? [];
        } catch {
          return false;
        }
        return ready(shown);
      },
      milliseconds,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the last rows read: ${JSON.stringify(shown.map(each => [each.label, each.expanded]))}`,
      {cause: caught},
    );
  }
  return shown;
}

/** Waits until the view of window `name` has rows that `ready` accepts, and gives them. */
export async function rowsWhen(
  name: string,
  ready: (rows: RowDetails[]) => boolean,
  milliseconds = 60_000,
): Promise<RowDetails[]> {
  let shown: RowDetails[] = [];
  try {
    await waitFor(
      `the rows of ${VIEW} in window ${name}`,
      async () => {
        try {
          shown = (await rowDetails(name, VIEW)) ?? [];
        } catch {
          return false;
        }
        return ready(shown);
      },
      milliseconds,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the last rows read (label, expanded): ${JSON.stringify(shown.map(each => [each.label, each.expanded]))}; the dev containers the engine holds (name, status, local folder): ${await engineHolds()}`,
      {cause: caught},
    );
  }
  return shown;
}

/** The dev containers the engine holds, as a failure says them: name, status and the folder label of each, or why they could not be read. */
async function engineHolds(): Promise<string> {
  try {
    return JSON.stringify(
      (
        await docker(
          'ps',
          '--all',
          '--no-trunc',
          '--filter',
          'label=devcontainer.local_folder',
          '--format',
          '{{.Names}}|{{.Status}}|{{.Label "devcontainer.local_folder"}}',
        )
      ).split('\n'),
    );
  } catch (caught) {
    return `not read: ${caught instanceof Error ? caught.message : String(caught)}`;
  }
}

/** A program for `dev.containers.dockerPath` that runs `intercept` first, and then passes the call on to docker. */
export function dockerWrapper(name: string, intercept: string): string {
  return scriptProgram(
    variable('HARNESS_RUN_FOLDER'),
    name,
    `${intercept}\nexec docker "$@"`,
  );
}

const execFileAsync = promisify(execFile);

/** What `docker <argv>` printed, trimmed. */
export async function docker(...argv: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.trim();
}

/** `State.Status` of a container, or `gone` when Docker has none by that name or id. */
export async function stateOf(container: string): Promise<string> {
  try {
    return await docker('inspect', '-f', '{{.State.Status}}', container);
  } catch {
    return 'gone';
  }
}

/** The full id of a container. */
export function idOf(container: string): Promise<string> {
  return docker('inspect', '-f', '{{.Id}}', container);
}

/**
 * Creates a container of the run named `runScopedName(base)` that the view lists as a dev container by the folder name
 * `base`, with `command` run in it. `started` false only creates it. `extra` is added to `docker create` before the image,
 * which is the run's dev container image unless `image` names another.
 */
export async function made(
  base: string,
  command: readonly string[],
  options: {
    started?: boolean;
    extra?: readonly string[];
    image?: string;
  } = {},
): Promise<string> {
  const container = runScopedName(base);
  await docker(
    options.started === false ? 'create' : 'run',
    ...(options.started === false ? [] : ['-d']),
    '--name',
    container,
    ...runLabelArguments(),
    '--label',
    `devcontainer.local_folder=${editorFolderOf(path.join(variable('HARNESS_RUN_FOLDER'), base))}`,
    ...(options.extra ?? []),
    options.image ?? variable('HARNESS_DEVCONTAINER_IMAGE'),
    ...command,
  );
  return container;
}

/** Opens the Dev Containers view in window `name` (the local one by default) and waits for the row labelled `label`. */
export async function viewed(label: string, name = 'local'): Promise<void> {
  await inWindow(name, 'workbench.view.remote');
  await rowsWhen(name, rows => rows.some(each => each.label === label));
}

/** The icon of the row labelled `label` in window `name`, or none when the view lists no such row. */
export async function iconOf(
  name: string,
  label: string,
): Promise<string | undefined> {
  try {
    return (await rowDetails(name, VIEW))?.find(each => each.label === label)
      ?.icon;
  } catch {
    return undefined;
  }
}

/** The containers of the engine whose name or folder label holds `text`, each as its id, name, status and folder; what a row that missed its icon is explained by. */
async function containersLike(text: string): Promise<string[]> {
  try {
    const {stdout} = await promisify(execFile)('docker', [
      'ps',
      '--all',
      '--format',
      '{{.ID}} {{.Names}} {{.Status}} {{.Label "devcontainer.local_folder"}}',
    ]);
    return stdout.split('\n').filter(line => line.includes(text));
  } catch (caught) {
    return [`docker ps failed: ${String(caught)}`];
  }
}

/**
 * Waits until the row labelled `label` of window `name` has the icon `icon`, or none when `icon` is undefined. A wait
 * that ends names the icon the row has then and the containers the engine holds for it, so that a red run says whether
 * the container was not running or the list had not caught up.
 */
export async function iconReaches(
  name: string,
  label: string,
  icon: string | undefined,
  milliseconds = 30_000,
): Promise<void> {
  try {
    await waitFor(
      `the row ${label} to have the icon ${String(icon)}`,
      async () => (await iconOf(name, label)) === icon,
      milliseconds,
    );
  } catch (caught) {
    throw new Error(
      `${String(caught)}; the row has the icon ${String(await iconOf(name, label))} now, and the engine holds ${JSON.stringify(await containersLike(label))}`,
      {cause: caught},
    );
  }
}

/** What the open dialog of window `name` says. */
export async function shown(name: string): Promise<{
  message: string;
  details: string;
  buttons: string[];
  kind: string | undefined;
}> {
  const dialog = await waitForDialog(name, 30_000);
  return {...dialog, kind: await dialogKindOf(name)};
}

/** Picks the context menu item `item` of the row `label` in window `name` (the local one by default). */
export function chosen(
  label: string,
  item: string,
  name = 'local',
): Promise<void> {
  return rowMenuAction(name, VIEW, label, item);
}

/**
 * Makes container `containerName` directly with Docker, carrying `labels` and the run's own labels: `docker create`
 * for a Created one, `docker run` of `true` for one that has exited.
 */
export async function labelledContainer(
  containerName: string,
  labels: Readonly<Record<string, string>>,
  state: 'created' | 'exited',
): Promise<void> {
  const labelArguments = Object.entries(labels).flatMap(([key, value]) => [
    '--label',
    `${key}=${value}`,
  ]);
  const image = variable('HARNESS_DEVCONTAINER_IMAGE');
  await execFileAsync(
    'docker',
    state === 'created'
      ? [
          'create',
          '--name',
          containerName,
          ...runLabelArguments(),
          ...labelArguments,
          image,
          'true',
        ]
      : [
          'run',
          '--name',
          containerName,
          ...runLabelArguments(),
          ...labelArguments,
          image,
          'true',
        ],
  );
}

/** The labels of row `rowLabel`'s context menu in window `name`, without the separators. */
export async function menuOf(
  rowLabel: string,
  name = 'local',
): Promise<string[]> {
  return (await rowContextMenu(name, VIEW, rowLabel)).filter(
    label => label !== '',
  );
}

/** Waits until the local window's view shows a row for every label of `labels`, and gives the rows. */
export async function shownRows(
  labels: readonly string[],
): Promise<RowDetails[]> {
  await inWindow('local', 'workbench.view.remote');
  return rowsWhen('local', rows =>
    labels.every(label => rows.some(each => each.label === label)),
  );
}

/** The row labelled `label`, of which `shownRows` guarantees one. */
export function rowOf<Shown extends {label: string}>(
  rows: readonly Shown[],
  label: string,
): Shown {
  const theRow = rows.find(each => each.label === label);
  if (theRow === undefined) {
    throw new Error(`the view holds no row ${label}`);
  }
  return theRow;
}

/** Whether the row `label` sits under the view's Dev Containers header, before Other Containers if that is shown. */
export function underDevContainers(
  rows: ReadonlyArray<{label: string}>,
  label: string,
): boolean {
  const rowAt = rows.findIndex(each => each.label === label);
  const devAt = rows.findIndex(each => each.label === VIEW);
  const otherAt = rows.findIndex(each => each.label === 'Other Containers');
  return rowAt > devAt && (otherAt === -1 || rowAt < otherAt);
}
