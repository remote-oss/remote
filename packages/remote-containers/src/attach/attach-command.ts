/**
 * @fileoverview Attach to Running Container: the warning, the checks of the Docker command, the picker over the running
 * containers, and the new window that opens on the container the user picks.
 */

import {
  type DecodedTarget,
  encodeAuthority,
  type OpenOutcome,
} from 'lib-authority';
import type {Logger} from 'lib-log';
import {HOST_TEMPLATES} from '../open/reopen.ts';
import {failureText} from '../surfaces/failure-strings.ts';
import type {HostRouteOutcome, RoutedHost} from '../open/reopen-ports.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import type {EngineHost} from '../engine/engine-host.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {
  applicableConfigOf,
  type AttachConfigFiles,
  workspaceFolderOf,
} from './config-files.ts';
import {
  type AttachItem,
  type AttachRow,
  attachSourceOf,
  runningItemsOf,
} from './containers.ts';
import {attachedSuffixOf} from './label.ts';

import {attachPickKeyOf} from './pick-record.ts';
import {type AttachedTarget, attachedPayloadOf} from './payload.ts';

/** The English templates of the dialogs this command shows. */
const COMMAND_TEMPLATES = {
  S365: 'There are no running containers to attach to.',
  S143: 'Docker returned an error.',
  confirm: 'OK',
} as const;

/** The window an attach opens: a new one, or the one that runs it. */
export type AttachWindow = 'new' | 'current';

/** The picker over the running containers, while it is open. */
export interface AttachPicker {
  /** Fills the picker with its items and stops its busy state. */
  fill: (items: readonly AttachItem[]) => void;
  /** The item the user picked; none when the picker was dismissed. */
  chosen: Promise<AttachItem | undefined>;
  /** Whether the picker is still shown: neither picked from, dismissed, nor closed by the editor. */
  isOpen: () => boolean;
  close: () => void;
}

/** Everything the command needs of the editor and the machine. */
export interface AttachPorts {
  /** The warning before the first attach of the profile; whether the command goes on. */
  warning(): Promise<boolean>;
  /**
   * The checks of the Docker command, which show their own dialog for any outcome but a pass; `started` is called once
   * the Docker program has started, never when it could not.
   */
  checks(
    cancellation: AbortSignal,
    started?: () => void,
  ): Promise<'passed' | 'ignored' | 'stopped'>;
  /** The engine of the window; none when the settings name no Docker program. */
  engine(): EngineHost | undefined;
  /** The name of the remote the window is on; none for a local window. */
  remoteName(): string | undefined;
  /** Asks the editor for the exec server of the window's authority and makes the host's ports from it. */
  hostRoute(): Promise<HostRouteOutcome>;
  /** The engine and the checks of the host a route reaches. */
  routed(route: RoutedHost): Pick<AttachPorts, 'engine' | 'checks'>;
  /** Opens the picker, empty and busy. */
  openPicker(): AttachPicker;
  /** Shows a modal with a detail and one button. */
  showModal(
    message: string,
    detail: string,
    button: string,
  ): PromiseLike<unknown>;
  /** Shows a non-modal error notification. */
  showError(text: string): void;
  /** The files that may apply to a container with this image and name. */
  configFiles(image: string, name: string): AttachConfigFiles;
  exists(file: string): Promise<boolean>;
  readText(file: string): Promise<string>;
  /** The engine the window is pinned to; empty for the default one. */
  pinnedEngine(): Promise<PinnedEngine>;
  /** The distro's UNC root in a WSL window; none otherwise. */
  wslRoot(): string | undefined;
  registerLabel(decoded: DecodedTarget, suffix: string): void;
  /** Records the target named `key` as picked, before its window opens. */
  recordPick(key: string): Promise<void>;
  /** Opens the authority, on the folder when there is one, in a new window or in the window that runs the command. */
  openWindow(
    authority: string,
    folder: string | undefined,
    target: AttachWindow,
  ): Promise<OpenOutcome>;
  translate: Translate;
  logger: Logger;
  cancellation: AbortSignal;
}

/** The folder the attach file that applies names, or none. */
async function folderOf(
  ports: AttachPorts,
  item: AttachItem,
): Promise<string | undefined> {
  const file = await applicableConfigOf(
    ports.configFiles(item.image, item.name),
    file => ports.exists(file),
  );
  if (file === undefined) {
    return undefined;
  }
  try {
    return workspaceFolderOf(await ports.readText(file));
  } catch {
    ports.logger.warn(
      `the attach configuration file ${file} could not be read`,
    );
    return undefined;
  }
}

/** Runs the command. */
export async function attachToRunningContainer(
  ports: AttachPorts,
): Promise<void> {
  const {translate, logger} = ports;
  // The window's host is reached before anything else, so a refusal leaves the window as it was.
  const route =
    ports.remoteName() === 'ssh-remote' ? await ports.hostRoute() : undefined;
  if (route?.kind === 'refused') {
    await ports.showModal(
      translate(HOST_TEMPLATES.refused),
      route.reason,
      translate(COMMAND_TEMPLATES.confirm),
    );
    return;
  }
  if (!(await ports.warning())) {
    return;
  }
  const active =
    route === undefined ? ports : {...ports, ...ports.routed(route)};
  const engine = active.engine();
  const opened: {picker?: AttachPicker} = {};
  const checked = await active.checks(ports.cancellation, () => {
    opened.picker ??= ports.openPicker();
  });
  if (engine === undefined || checked === 'stopped') {
    opened.picker?.close();
    return;
  }
  const early = opened.picker;
  if (checked === 'passed' && early !== undefined && !early.isOpen()) {
    return;
  }
  const picker = early?.isOpen() ? early : ports.openPicker();
  const items = await runningItemsOf(engine, ports.cancellation);
  if ('failed' in items) {
    logger.warn(`the running containers could not be listed: ${items.failed}`);
    picker.close();
    await ports.showModal(
      translate(COMMAND_TEMPLATES.S143),
      items.failed,
      translate(COMMAND_TEMPLATES.confirm),
    );
    return;
  }
  if (items.length === 0) {
    picker.close();
    await ports.showModal(
      '',
      translate(COMMAND_TEMPLATES.S365),
      translate(COMMAND_TEMPLATES.confirm),
    );
    return;
  }
  picker.fill(items);
  const item = await picker.chosen;
  if (item === undefined) {
    return;
  }
  await attachTo(ports, item, 'new', undefined, route);
}

/** Opens a window on `item` after the checks: the container is the one the user picked, in the window `target`. */
async function attachTo(
  ports: AttachPorts,
  item: AttachItem,
  target: AttachWindow,
  chosenFolder?: string,
  route?: RoutedHost,
): Promise<void> {
  const {translate, logger} = ports;
  const folder = chosenFolder ?? (await folderOf(ports, item));
  // The host's engine is its own: the engine this window is pinned to does not reach it.
  const pinned = route === undefined ? await ports.pinnedEngine() : {};
  const wslRoot = ports.wslRoot();
  const attached: AttachedTarget = {
    containerName: `/${item.name}`,
    ...pinned,
    ...(wslRoot === undefined ? {} : {cwd: wslRoot}),
  };
  const payload = attachedPayloadOf(attached);
  const decoded: DecodedTarget = {
    family: 'attached-container',
    target: {payload, ...(route === undefined ? {} : {outer: route.outer})},
    rawHostString: payload,
  };
  ports.registerLabel(
    decoded,
    attachedSuffixOf(
      {image: item.image, name: item.name},
      pinned,
      translate,
      route?.host.alias,
    ),
  );
  await ports.recordPick(attachPickKeyOf(attached));
  const opened = await ports.openWindow(
    encodeAuthority(decoded),
    folder,
    target,
  );
  if (opened.kind === 'rejected') {
    logger.warn(`Attach to Running Container was refused: ${opened.reason}`);
  }
}

/** What attaching from a row needs besides the command's: the start of a container. */
export interface AttachRowPorts extends AttachPorts {
  /** Starts the container, and says whether it is started: a failure is shown to the user by the start itself. */
  startContainer(containerId: string): Promise<boolean>;
}

/** Attaches to the container of a row: the warning and the checks first, the container started when it is not running. */
export async function attachToContainerRow(
  ports: AttachRowPorts,
  source: AttachRow,
  target: AttachWindow,
  folder?: string,
): Promise<void> {
  if (!(await ports.warning())) {
    return;
  }
  const checked = await ports.checks(ports.cancellation);
  if (ports.engine() === undefined || checked === 'stopped') {
    return;
  }
  if (source.state !== 'running') {
    if (!(await ports.startContainer(source.containerId))) {
      return;
    }
  }
  await attachTo(
    ports,
    {
      label: source.name,
      description: source.image,
      containerId: source.containerId,
      image: source.image,
      name: source.name,
    },
    target,
    folder,
  );
}

/**
 * Attaches to the container a Container Tools row names by its full id, in a new window: the warning and the checks
 * first, then the container as the engine knows it. A container that no longer exists shows the message of an attach to a
 * missing container and opens nothing; one that is stopped or paused still opens the window, whose own dialog says so.
 */
export async function attachToViewletContainer(
  ports: AttachPorts,
  containerId: string,
): Promise<void> {
  if (!(await ports.warning())) {
    return;
  }
  const checked = await ports.checks(ports.cancellation);
  const engine = ports.engine();
  if (engine === undefined || checked === 'stopped') {
    return;
  }
  const source = await attachSourceOf(engine, containerId, ports.cancellation);
  if (source === undefined) {
    ports.showError(failureText('S053', [containerId], ports.translate));
    return;
  }
  await attachTo(
    ports,
    {
      label: source.name,
      description: source.image,
      containerId: source.containerId,
      image: source.image,
      name: source.name,
    },
    'new',
  );
}
