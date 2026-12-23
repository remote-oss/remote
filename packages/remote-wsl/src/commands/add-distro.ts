/**
 * @fileoverview Add a Distro: the one flow behind the view's button, the hidden palette id, "Install New..."
 * and the no-distro notification's "Add Distro". It opens the install picker (the distributions WSL offers online,
 * then "Browse Store..."), and the pick either types WSL's install line into a new terminal or opens the Store. It
 * installs nothing without a pick, watches nothing after the install and writes nothing (BR-5, BR-6, BR-8).
 */

import type {Logger} from 'lib-log';
import {
  type CatalogueResult,
  installCommandLine,
  type OnlineRow,
  sortOnlineCatalogue,
} from 'lib-wsl';
import {quickPickText} from '../text/neutral-text.ts';

/** The Store's search for Linux, the one place a distribution comes from (`reading-2348-store-link`). */
export const STORE_LINK = 'ms-windows-store://search/?query=Linux';

/** An entry of the install picker: a distribution by its internal name, or the link to the Store. */
export type InstallPickItem =
  | {readonly kind: 'distro'; readonly label: string; readonly name: string}
  | {readonly kind: 'store'; readonly label: string};

/** What the flow came to. */
export type AddDistroOutcome =
  | {readonly kind: 'started'; readonly name: string}
  | {readonly kind: 'store'}
  | {readonly kind: 'cancelled'}
  | {readonly kind: 'listFailed'};

/** A terminal of the user's default profile. */
export interface InstallTerminal {
  /** Brings the terminal in front with the keyboard in it. */
  show(): void;
  /** Types `text` at its prompt and runs it, visibly. */
  sendText(text: string): void;
}

/** What the flow needs of the machine and the editor. */
export interface AddDistroPorts {
  /** The distributions WSL offers online, read at the time of the call. */
  catalogue(cancellation: AbortSignal): Promise<CatalogueResult>;
  /**
   * Opens the picker at once, single select, with `placeholder`, an empty filter and its first item focused, busy until
   * `items` settles; the picked item, or nothing when the user dismisses it.
   */
  pick(
    placeholder: string,
    items: Promise<readonly InstallPickItem[]>,
  ): Promise<InstallPickItem | undefined>;
  /** A new terminal named `name`, never an existing one. */
  createTerminal(name: string): InstallTerminal;
  /** Opens `link` outside the editor. */
  openExternal(link: string): PromiseLike<unknown>;
  cancellation: AbortSignal;
  logger: Logger;
  /** The texts, in the user's language: the picker's placeholder, the Store entry's label and the terminal's name. */
  texts: {placeholder: string; browseStore: string; terminalName: string};
}

/** The picker's entry for `row`: its friendly name as display text, so that `$(` in it is no icon. */
function itemOf(entry: OnlineRow): InstallPickItem {
  return {
    kind: 'distro',
    label: quickPickText(entry.friendlyName),
    name: entry.name,
  };
}

/**
 * The items of the picker: one per row of the online list in the order of `sortOnlineCatalogue`, then the Store entry.
 * A list that cannot be read, or that has no row, leaves the Store entry alone and writes one line (7.E4).
 */
async function itemsOf(
  ports: AddDistroPorts,
  failed: {value: boolean},
): Promise<readonly InstallPickItem[]> {
  const store: InstallPickItem = {
    kind: 'store',
    label: ports.texts.browseStore,
  };
  const result = await ports
    .catalogue(ports.cancellation)
    .catch((caught: unknown): CatalogueResult => ({
      kind: 'unavailable',
      detail: caught instanceof Error ? caught.message : String(caught),
    }));
  if (result.kind === 'unavailable' || result.rows.length === 0) {
    failed.value = true;
    ports.logger.info(
      `the online list of WSL distributions could not be read: ${result.kind === 'unavailable' ? result.detail : 'it has no distribution'}`,
    );
    return [store];
  }
  return [...sortOnlineCatalogue(result.rows).map(itemOf), store];
}

/** Types the install of `name` into a new terminal; nothing happens for a name that cannot go into a command. */
function install(ports: AddDistroPorts, name: string): AddDistroOutcome {
  const line = installCommandLine(name);
  if (line.kind === 'invalidName') {
    ports.logger.info(
      `the install of a distribution whose name is not a valid name was refused: ${JSON.stringify(name)}`,
    );
    return {kind: 'cancelled'};
  }
  const terminal = ports.createTerminal(ports.texts.terminalName);
  terminal.show();
  terminal.sendText(line.text);
  return {kind: 'started', name};
}

/**
 * The flow. A pick of "Browse Store..." opens the Store link once and no terminal; a pick of a distribution installs
 * it in a terminal of its own, whatever terminals exist; Escape does nothing. After a list that could not be read, the
 * picker holds the Store entry alone, and Escape then answers `listFailed`.
 */
export async function addDistro(
  ports: AddDistroPorts,
): Promise<AddDistroOutcome> {
  const failed = {value: false};
  const picked = await ports.pick(
    ports.texts.placeholder,
    itemsOf(ports, failed),
  );
  if (picked === undefined) {
    return failed.value ? {kind: 'listFailed'} : {kind: 'cancelled'};
  }
  if (picked.kind === 'store') {
    await ports.openExternal(STORE_LINK);
    return {kind: 'store'};
  }
  return install(ports, picked.name);
}
