/**
 * @fileoverview The Dev Containers view as a pure tree: the engine's containers, the window's facts and the
 * time go in, and the groups, rows, labels, descriptions, tooltips, icons, `viewItem` tokens, stable ids and the
 * welcome key come out. No editor, no engine and no file is touched here.
 */

import {
  devContainerFolderOf,
  isComposeContainer,
  isDevContainer,
  localFolderOf,
} from '../lifecycle/labels.ts';
import {type FolderHistory, listedFoldersOf} from '../attach/folder-history.ts';
import {hostPathOf, POSIX_PATHS} from '../host-path.ts';
import {filled} from '../surfaces/filled.ts';
import {githubAddressOf, githubRepositoryOf} from './github-repository.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {ListedContainer} from './listed-containers.ts';
import {agoPhraseOf, elapsedPhraseOf} from './relative-time.ts';
import type {TooltipLine} from './volumes-model.ts';

/** The English template of each text of the tree, by its string id; the first is the view's name. */
const EXPLORER_TEMPLATES = {
  viewName: 'Dev Containers',
  S267: 'Other Containers',
  S022: 'Active Folder {0}',
} as const;

/** The icon of a row, by its name in the icon table. */
export type RowIcon =
  'vmActive' | 'vmRunning' | 'vm' | 'vmOutline' | 'folder' | 'folderActive';

/** One row: a container, or the folder a Docker Compose dev container's window opens, which is its only child. */
export interface TargetRow {
  id: string;
  /** The container a folder row belongs to; none for a container row, whose id it is. */
  containerId?: string;
  /** The name of the container of a folder row recorded in the folder history; none for any other row. */
  containerName?: string;
  /** The image and the Docker state of the container of a recorded folder row, which opening the folder attaches to. */
  container?: {image: string; state: string};
  label: string;
  description: string;
  tooltip: string;
  /** The tooltip of a container cloned into a volume, as lines (the multi-line block of a volume clone); none for any other row. */
  tooltipLines?: readonly TooltipLine[];
  icon: RowIcon;
  viewItem: string;
  children: readonly TargetRow[];
}

/** A group header and its rows. */
export interface TargetGroup {
  id: 'devContainers' | 'otherContainers';
  label: string;
  rows: readonly TargetRow[];
}

/** The welcome text the view shows in place of, or beside, its groups. */
export type WelcomeKey =
  | 'needsDockerStartOrInstall'
  | 'needsSSHCredentials'
  | 'noContainersWithFolder'
  | 'noContainersWithoutFolder';

/** The whole tree. */
export interface TargetsTree {
  welcome: WelcomeKey | undefined;
  groups: readonly TargetGroup[];
}

/** What the tree is made from. */
export interface TargetsInput {
  /** The engine's containers, or `unreachable` when it couldn't be asked. */
  containers: readonly ListedContainer[] | 'unreachable';
  /** The welcome that an unreachable engine shows instead of the generic one; none shows the generic one. */
  failureWelcome?: WelcomeKey;
  window: {
    folderOpen: boolean;
    /** The connection the window holds; none in a window that isn't a dev container's. */
    connection:
      | {containerId: string; hostPath: string; remoteWorkspaceFolder: string}
      | undefined;
  };
  /** The folders opened in attached containers, by container name. */
  folderHistory: FolderHistory;
  /** The ids of the dev containers whose configuration exists on the host. */
  withConfiguration: ReadonlySet<string>;
  /** The time the tree is built, in epoch milliseconds. */
  now: number;
  translate: Translate;
  /** The platform of the editor's UI, which decides how a folder label's value is split into its name (BR-3). */
  platform: string;
}

/**
 * How long a container that never exited has run before its tooltip gains a clause. Readings put the threshold between
 * 7 h 25 min (still bare) and 29 h ("1 day"); a day is the point inside that range that reads "1 day".
 */
const LONG_RUN_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The states whose Docker name is a `viewItem` token. */
const STATE_TOKENS: readonly string[] = [
  'running',
  'exited',
  'created',
  'paused',
  'restarting',
];

/** The states in which Docker lets the row start, stop and remove its container, one list for each action. */
const START_STATES: readonly string[] = ['exited', 'created', 'restarting'];
const STOP_STATES: readonly string[] = ['running', 'paused'];
const REMOVE_STATES: readonly string[] = ['running', 'paused', 'exited'];

/**
 * BR-9's order for an English display language: the collator's default strength, which puts punctuation first, a
 * hyphen before a letter, lower case before upper case, and an accented letter after the plain ones, and compares
 * digits as characters (AC-48).
 */
export const LABEL_COLLATOR = new Intl.Collator('en');

/** The icon of a container's state (§3.3). */
function iconOf(state: string): RowIcon {
  if (state === 'running') {
    return 'vmRunning';
  }
  return state === 'paused' || state === 'restarting' ? 'vmOutline' : 'vm';
}

/** The state as the tooltip words it. */
function stateWordOf(state: string): string {
  return state.charAt(0).toUpperCase() + state.slice(1);
}

/** The tooltip's relative-time clause or none. */
function clauseOf(
  container: ListedContainer,
  now: number,
  translate: Translate,
): string | undefined {
  const {state, startedAt, finishedAt} = container;
  function phrase(since: number): string {
    return elapsedPhraseOf(now - since, translate);
  }
  function agoPhrase(since: number): string {
    return agoPhraseOf(now - since, translate);
  }
  if (state === 'exited') {
    return finishedAt === undefined ? undefined : agoPhrase(finishedAt);
  }
  if (state === 'restarting') {
    const since = finishedAt ?? startedAt;
    return since === undefined ? undefined : phrase(since);
  }
  const exitedBefore = finishedAt !== undefined;
  if (startedAt === undefined) {
    return undefined;
  }
  if (state === 'running') {
    return exitedBefore || now - startedAt >= LONG_RUN_MILLISECONDS
      ? phrase(startedAt)
      : undefined;
  }
  return state === 'paused' && exitedBefore ? agoPhrase(startedAt) : undefined;
}

/**
 * The tokens of the actions a row offers; the manifest's menus only match them. A window's own row offers none that
 * would end its connection or open it again.
 */
function actionTokensOf(
  state: string,
  own: boolean,
  openable: boolean,
): string[] {
  return [
    ...(openable && !own ? ['openFolder'] : []),
    ...(!own && START_STATES.includes(state) ? ['start'] : []),
    ...(!own && STOP_STATES.includes(state) ? ['stop'] : []),
    ...(!own && REMOVE_STATES.includes(state) ? ['remove'] : []),
    'details',
    'inspect',
    'log',
  ];
}

/** The folder a Compose dev container opens in the container: where the container mounts its host folder, if it does. */
function workspaceFolderOf(container: ListedContainer): string | undefined {
  const folder = localFolderOf(container.labels);
  return container.binds.find(bind => bind.source === folder)?.destination;
}

/** The row of the folder a Compose dev container's window opens, under the row of its primary container. */
function folderRowOf(
  container: ListedContainer,
  workspace: string,
  input: TargetsInput,
  openable: boolean,
): TargetRow {
  const own = input.window.connection?.containerId === container.id;
  const label = hostPathOf(input.platform).nameOf(workspace);
  const active = own && input.window.folderOpen;
  return {
    id: `${container.id}/folder`,
    containerId: container.id,
    label,
    description: workspace,
    tooltip: active
      ? filled(input.translate, EXPLORER_TEMPLATES.S022, [label])
      : label,
    icon: active ? 'folderActive' : 'folder',
    viewItem: [
      'folder',
      ...(own ? ['own'] : []),
      ...(active ? ['activeFolder'] : []),
      ...(openable && !own ? ['openFolder'] : []),
    ].join(' '),
    children: [],
  };
}

/**
 * The rows of the folders recorded for a container, which are the container's own, so their names are split at slashes.
 * The active one has the active icon and only the actions of a folder that is open; the recent ones open in a window and
 * are removed from the history without asking. A dev container's original folder, `original`, is not recorded: it is
 * the first row, active when no recorded folder is, and never removed.
 */
function recordedFolderRowsOf(
  container: ListedContainer,
  folders: readonly string[],
  input: TargetsInput,
  original?: string,
): TargetRow[] {
  const own = input.window.connection?.containerId === container.id;
  const active = input.folderHistory[container.name]?.active;
  return (original === undefined ? folders : [original, ...folders]).map(
    folder => {
      const label = POSIX_PATHS.nameOf(folder);
      const isOriginal = folder === original;
      const isActive =
        own && (isOriginal ? active === undefined : folder === active);
      return {
        id: `${container.id}/folder/${folder}`,
        containerId: container.id,
        containerName: container.name,
        container: {image: container.image, state: container.state},
        label,
        description: folder,
        tooltip: isActive
          ? filled(input.translate, EXPLORER_TEMPLATES.S022, [label])
          : label,
        icon: isActive ? 'folderActive' : 'folder',
        viewItem: [
          'folder',
          ...(original === undefined ? [] : ['devFolder']),
          ...(isActive
            ? [...(original === undefined ? ['own'] : []), 'activeFolder']
            : ['openFolder']),
          ...(isActive || isOriginal ? [] : ['removeFolder']),
        ].join(' '),
        children: [],
      };
    },
  );
}

/** The labels of a container cloned into a Dev Container Volume: the source repository and the volume. */
const REPOSITORY_LABEL = 'vsch.local.repository';
const VOLUME_LABEL = 'vsch.local.repository.volume';

/** The repository line of a volume clone's tooltip: `owner/repo` for a GitHub source, else `unknown-owner/<name>`, never the raw address. */
function repositoryLineOf(source: string): TooltipLine {
  const github = githubRepositoryOf(source);
  if (github !== undefined) {
    const link = githubAddressOf(github);
    const text = `${github.owner}/${github.repository}`;
    return link === undefined
      ? {icon: 'github', text}
      : {icon: 'github', text, link};
  }
  const name = source
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .pop();
  return {icon: 'source-control', text: `unknown-owner/${String(name)}`};
}

/** The four lines of the tooltip of a volume clone's row: its label and name, repository, volume and status. */
function volumeTooltipOf(
  labels: Readonly<Record<string, string>>,
  heading: string,
  status: string,
): readonly TooltipLine[] | undefined {
  const source = labels[REPOSITORY_LABEL];
  const volume = labels[VOLUME_LABEL];
  if (source === undefined || volume === undefined) {
    return undefined;
  }
  return [
    {icon: 'vm', text: heading},
    repositoryLineOf(source),
    {icon: 'file-symlink-directory', text: volume},
    {icon: 'vm', text: status},
  ];
}

/** The row of one container. */
function rowOf(container: ListedContainer, input: TargetsInput): TargetRow {
  const {labels, id: containerId, name, image, state} = container;
  const devContainer = isDevContainer(labels);
  const own = input.window.connection?.containerId === containerId;
  const folder = devContainerFolderOf(labels);
  const label =
    folder === undefined ? image : hostPathOf(input.platform).nameOf(folder);
  const status = own ? 'Connected' : stateWordOf(state);
  const clause = own
    ? undefined
    : clauseOf(container, input.now, input.translate);
  const configured = devContainer && input.withConfiguration.has(containerId);
  const workspace =
    devContainer && isComposeContainer(labels)
      ? workspaceFolderOf(container)
      : undefined;
  const compose = devContainer && isComposeContainer(labels);
  const recordedFolders = listedFoldersOf(input.folderHistory, name);
  const bindMountOriginal =
    devContainer && !compose ? input.folderHistory[name]?.original : undefined;
  const folderRows =
    bindMountOriginal !== undefined
      ? recordedFolders.length > 0
        ? recordedFolderRowsOf(
            container,
            recordedFolders,
            input,
            bindMountOriginal,
          )
        : []
      : !devContainer && recordedFolders.length > 1
        ? recordedFolderRowsOf(container, recordedFolders, input)
        : [];
  const tokens = [
    'container',
    devContainer ? 'dev' : 'other',
    ...(STATE_TOKENS.includes(state) ? [state] : []),
    ...(own ? ['own'] : []),
    ...(own &&
    devContainer &&
    !compose &&
    input.window.folderOpen &&
    folderRows.length === 0
      ? ['activeFolder']
      : []),
    ...(configured ? ['configuration'] : []),
    ...(devContainer ? [] : ['attach']),
    ...actionTokensOf(
      state,
      own,
      configured && !compose && folderRows.length === 0,
    ),
  ];
  const heading = `${label} (${name})`;
  const statusText = `${status}${clause === undefined ? '' : ` ${clause}`}`;
  const tooltipLines = volumeTooltipOf(labels, heading, statusText);
  return {
    id: containerId,
    label,
    description: name,
    tooltip: `${heading} ${statusText}`,
    ...(tooltipLines === undefined ? {} : {tooltipLines}),
    icon: own ? 'vmActive' : iconOf(state),
    viewItem: tokens.join(' '),
    children:
      workspace === undefined
        ? folderRows
        : [folderRowOf(container, workspace, input, configured)],
  };
}

/** Whether the row of `container` is in the group of dev containers: one with a configuration, or an attached one that has opened a folder. */
function inDevContainers(
  container: ListedContainer,
  input: TargetsInput,
): boolean {
  return (
    isDevContainer(container.labels) ||
    listedFoldersOf(input.folderHistory, container.name).length > 0
  );
}

/** The rows of `containers` in order: by label, then the most recently created first. */
function sortedRows(
  containers: readonly ListedContainer[],
  input: TargetsInput,
): TargetRow[] {
  return containers
    .map(container => ({container, target: rowOf(container, input)}))
    .sort(
      (left, right) =>
        LABEL_COLLATOR.compare(left.target.label, right.target.label) ||
        right.container.createdAt - left.container.createdAt ||
        left.container.id.localeCompare(right.container.id),
    )
    .map(entry => entry.target);
}

/** The tree: the groups, each only while it has a row, and the welcome key when there is nothing to list. */
export function targetsTreeOf(input: TargetsInput): TargetsTree {
  const {containers, translate} = input;
  if (containers === 'unreachable') {
    return {
      welcome: input.failureWelcome ?? 'needsDockerStartOrInstall',
      groups: [],
    };
  }
  if (containers.length === 0) {
    return {
      welcome: input.window.folderOpen
        ? 'noContainersWithFolder'
        : 'noContainersWithoutFolder',
      groups: [],
    };
  }
  const groups: TargetGroup[] = [
    {
      id: 'devContainers',
      label: translate(EXPLORER_TEMPLATES.viewName),
      rows: sortedRows(
        containers.filter(container => inDevContainers(container, input)),
        input,
      ),
    },
    {
      id: 'otherContainers',
      label: translate(EXPLORER_TEMPLATES.S267),
      rows: sortedRows(
        containers.filter(container => !inDevContainers(container, input)),
        input,
      ),
    },
  ];
  return {
    welcome: undefined,
    groups: groups.filter(group => group.rows.length > 0),
  };
}

/** A folder of the history as a command was given it: the folder, and the container it was opened in. */
export interface RecordedFolder {
  folder: string;
  containerName: string;
  containerId: string;
  image: string;
  state: string;
  /** Whether the container is a dev container, whose folder opens through its configuration and not through Attach. */
  devContainer: boolean;
}

/** The recorded folder a command was given a row of; none for any other argument. */
export function recordedFolderOf(
  argument: unknown,
): RecordedFolder | undefined {
  const entry = argument as Partial<TargetRow> | undefined;
  return typeof entry?.containerName === 'string' &&
    typeof entry.containerId === 'string' &&
    typeof entry.container?.image === 'string' &&
    typeof entry.container.state === 'string' &&
    typeof entry.description === 'string' &&
    typeof entry.viewItem === 'string' &&
    entry.viewItem.split(' ').includes('folder')
    ? {
        folder: entry.description,
        containerName: entry.containerName,
        containerId: entry.containerId,
        image: entry.container.image,
        state: entry.container.state,
        devContainer: entry.viewItem.split(' ').includes('devFolder'),
      }
    : undefined;
}
