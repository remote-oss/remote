/**
 * @fileoverview D12's connect commands and the distro picker behind them (brief-wsl-picker): the plain connect opens
 * WSL's default distro, the "using Distro" connect opens the distro picked in `pickDistro`, each in the current window
 * or a new one, with one open and no question.
 */

import type {CommandHandler} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import type {OpenOutcome, OpenTarget} from 'lib-authority';
import {type DistroInventory, type DistroRow, validDistroName} from 'lib-wsl';
import {quickPickText} from '../text/neutral-text.ts';

/** One item of a quick pick. */
export interface PickItem {
  readonly label: string;
  readonly description?: string;
}

/** The descriptions a distro's row can carry, in the user's language. */
export interface DistroDescriptionTexts {
  /** STR:S066, the default distro's description. */
  defaultDistro: string;
  /** STR:S067, a WSL 1 distro's description. */
  wslOne: string;
}

/** The texts of the picker and the no-distro notice, in the user's language. */
interface ConnectTexts extends DistroDescriptionTexts {
  /** STR:S043, the picker's placeholder. */
  placeholder: string;
  /** STR:S069 with its icon, the picker's last item. */
  installNew: string;
  /** STR:S033, the no-distro notice. */
  noDistro: string;
  /** STR:S005, the notice's button when its caller asks for it. */
  addDistro: string;
}

/** What the connect commands need of WSL and the editor. */
export interface ConnectPorts {
  inventory: Pick<DistroInventory, 'distros'>;
  /** Shows a single-select quick pick with no title, the first item focused; the index picked, or none. */
  showQuickPick(
    items: readonly PickItem[],
    placeholder: string,
  ): PromiseLike<number | undefined>;
  /** Shows an information notification with `buttons`; the button pressed, or none. */
  showInformation(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Opens an empty window on `authority` in `target`. */
  openRemote(authority: string, target: OpenTarget): Promise<OpenOutcome>;
  /** The add-a-distro flow. */
  addDistro(): PromiseLike<unknown>;
  texts: ConnectTexts;
  logger: Logger;
  /** Ends a list read when the window closes. */
  cancellation: AbortSignal;
  /** Whether this window is connected to a WSL distro. */
  inWslWindow(): boolean;
}

/** What the picker gave. */
export type PickOutcome =
  | {readonly kind: 'picked'; readonly registeredName: string}
  | {readonly kind: 'installNew'}
  | {readonly kind: 'cancelled'};

/** What the list read gave the commands: the rows, no distro, or nothing usable (already logged). */
type ListedDistros =
  | {readonly kind: 'rows'; readonly rows: readonly DistroRow[]}
  | {readonly kind: 'noDistro'}
  | {readonly kind: 'unread'};

/** -1, 0 or 1 as `left` sorts before, with or after `right` by UTF-16 code units. */
function byCodeUnits(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/** -1, 0 or 1 as distro `left` sorts before, with or after `right`: by the code units of the lower-cased names, ties by the names as registered. */
export function byDistroName(
  left: Pick<DistroRow, 'name'>,
  right: Pick<DistroRow, 'name'>,
): number {
  return (
    byCodeUnits(left.name.toLowerCase(), right.name.toLowerCase()) ||
    byCodeUnits(left.name, right.name)
  );
}

/** `rows` in the picker's order (BR-2): WSL's default first, then the others in `byDistroName` order. */
export function pickerOrder(rows: readonly DistroRow[]): DistroRow[] {
  const others = rows.filter(entry => !entry.isDefault).sort(byDistroName);
  return [...rows.filter(entry => entry.isDefault), ...others];
}

/** The description of `entry`'s row: `default distro`, else `wsl1` for a WSL 1 distro, else none. */
export function distroDescriptionOf(
  entry: Pick<DistroRow, 'isDefault' | 'version'>,
  texts: DistroDescriptionTexts,
): string | undefined {
  if (entry.isDefault) {
    return texts.defaultDistro;
  }
  return entry.version === 1 ? texts.wslOne : undefined;
}

/** The picker's item for `entry`: its name, and its description when it has one. */
function itemOf(entry: DistroRow, texts: ConnectTexts): PickItem {
  const label = quickPickText(entry.name);
  const description = distroDescriptionOf(entry, texts);
  return description === undefined ? {label} : {label, description};
}

/** The installed distros, read afresh; a read that fails writes one line. */
async function listedDistros(ports: ConnectPorts): Promise<ListedDistros> {
  ports.logger.info('reading the WSL distro list');
  const listed = await ports.inventory.distros(
    {includeDockerDesktop: false},
    ports.cancellation,
  );
  if (listed.kind === 'rows') {
    ports.logger.info(
      `the WSL distro list holds ${String(listed.rows.length)} distros`,
    );
    return listed;
  }
  if (listed.kind === 'noDistro') {
    ports.logger.info('the WSL distro list holds no distro');
    return listed;
  }
  const detail =
    listed.kind === 'failed' ? listed.failure.detail : listed.detail;
  ports.logger.info(`the WSL distro list could not be read: ${detail}`);
  return {kind: 'unread'};
}

/**
 * The shared no-distro notice (STR:S033): with the "Add Distro" button (STR:S005) when `withAddDistro` asks for it,
 * which then runs the add-a-distro flow. The command ends once the notice shows; the button is answered after it.
 */
function showNoDistro(ports: ConnectPorts, withAddDistro: boolean): void {
  const {texts} = ports;
  void Promise.resolve(
    ports.showInformation(
      texts.noDistro,
      withAddDistro ? [texts.addDistro] : [],
    ),
  )
    .then(async pressed => {
      if (withAddDistro && pressed === texts.addDistro) {
        await ports.addDistro();
      }
    })
    .catch((caught: unknown) => {
      ports.logger.info(
        `the no-distro notice's button failed: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    });
}

/** The picker over `rows`, with "Install New..." last. */
export async function pickDistro(
  rows: readonly DistroRow[],
  ports: ConnectPorts,
): Promise<PickOutcome> {
  const ordered = pickerOrder(rows);
  const items = [
    ...ordered.map(entry => itemOf(entry, ports.texts)),
    {label: ports.texts.installNew},
  ];
  const index = await ports.showQuickPick(items, ports.texts.placeholder);
  if (index === undefined) {
    return {kind: 'cancelled'};
  }
  const picked = ordered[index];
  return picked === undefined
    ? {kind: 'installNew'}
    : {kind: 'picked', registeredName: picked.name};
}

/** Opens `registeredName` in `target`, once its name passes `validDistroName`; a refusal writes one line. */
export async function openDistro(
  registeredName: string,
  target: OpenTarget,
  ports: Pick<ConnectPorts, 'openRemote' | 'logger'>,
): Promise<void> {
  if (!validDistroName(registeredName)) {
    ports.logger.info(
      `the distro name ${JSON.stringify(registeredName)} is not one WSL accepts, so no window opens`,
    );
    return;
  }
  const outcome = await ports.openRemote(`wsl+${registeredName}`, target);
  if (outcome.kind === 'rejected') {
    ports.logger.info(
      `the window for ${registeredName} did not open: ${outcome.reason}`,
    );
  }
}

/** "Connect to WSL": WSL's default distro at the moment it runs, with no picker. */
async function connectToDefault(
  target: OpenTarget,
  ports: ConnectPorts,
): Promise<void> {
  const listed = await listedDistros(ports);
  if (listed.kind === 'noDistro') {
    showNoDistro(ports, true);
    return;
  }
  if (listed.kind === 'unread') {
    return;
  }
  const chosen = listed.rows.find(entry => entry.isDefault);
  if (chosen === undefined) {
    ports.logger.info('the WSL distro list marks no default distro');
    return;
  }
  await openDistro(chosen.name, target, ports);
}

/** "Connect to WSL using Distro...": the distro picked in the picker. */
async function connectUsingDistro(
  target: OpenTarget,
  ports: ConnectPorts,
): Promise<void> {
  const listed = await listedDistros(ports);
  if (listed.kind === 'noDistro') {
    showNoDistro(ports, false);
    return;
  }
  if (listed.kind === 'unread') {
    return;
  }
  const outcome = await pickDistro(listed.rows, ports);
  if (outcome.kind === 'installNew') {
    await ports.addDistro();
  } else if (outcome.kind === 'picked') {
    await openDistro(outcome.registeredName, target, ports);
  }
}

/** The four connect commands' handlers, available when `available` says so. */
export function connectHandlers(
  available: () => boolean,
  ports: ConnectPorts,
): {
  connect: CommandHandler;
  remoteWslConnectInNewWindow: CommandHandler;
  connectUsingDistro: CommandHandler;
  connectUsingDistroInNewWindow: CommandHandler;
} {
  function handler(run: () => Promise<void>): CommandHandler {
    return {isAvailable: available, execute: run};
  }
  return {
    // In a WSL window the plain connect asks which distro, as the picker does.
    connect: handler(() =>
      ports.inWslWindow()
        ? connectUsingDistro('current', ports)
        : connectToDefault('current', ports),
    ),
    remoteWslConnectInNewWindow: handler(() => connectToDefault('new', ports)),
    connectUsingDistro: handler(() => connectUsingDistro('current', ports)),
    connectUsingDistroInNewWindow: handler(() =>
      connectUsingDistro('new', ports),
    ),
  };
}
