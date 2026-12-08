/**
 * @fileoverview The text a dev container window shows after its folder: the configuration's name, or none, and the
 * Docker context when the target carries one.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';

/** The English templates of the suffix. */
const WINDOW_TEMPLATES = {
  S114: 'Dev Container: {0}{1}',
  S118: 'Dev Container{0}',
  /** The label of a window that explores a volume; it has no string id of its own. */
  explored: 'Inspect Volume',
  /** The label of a window that is the recovery container of a volume; it has no string id of its own. */
  recovery: 'Recovery Container',
} as const;

/** What the connection knows of its identity. */
export interface WindowIdentity {
  name: string | undefined;
  /** The engine's label: its host if the connection is pinned to one, else its Docker context. */
  context: string | undefined;
  /** The SSH host the engine runs on, when the window was reached through one: the title names it before any Docker context, the Open Recent entry does not. */
  sshHost?: string;
  /** Whether the window explores a volume, which its label names in place of a configuration. */
  explored?: boolean;
  /** Whether the window is the recovery container of a volume, which its label names in place of a configuration. */
  recovery?: boolean;
}

/** The suffix of the window's label; the name is kept as it is, spaces included. */
export function workspaceSuffixOf(
  identity: WindowIdentity | undefined,
  translate: Translate,
): string {
  if (identity?.recovery === true) {
    return translate(WINDOW_TEMPLATES.recovery);
  }
  if (identity?.explored === true) {
    return translate(WINDOW_TEMPLATES.explored);
  }
  const where = identity?.sshHost ?? identity?.context;
  const context = where === undefined ? ' @ mutant' : ` @ ${where}-mutant`;
  const name = identity?.name;
  return name === undefined || name === ''
    ? filled(translate, WINDOW_TEMPLATES.S118, [context])
    : filled(translate, WINDOW_TEMPLATES.S114, [name, context]);
}
