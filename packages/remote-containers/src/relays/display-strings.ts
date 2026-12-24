/**
 * @fileoverview The texts of display forwarding, by their string ids, and the text one of them gives with its
 * values.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';

/** The English template of each text, by the id of the editor's string table, or by a name of ours. */
const DISPLAY_TEMPLATES = {
  S097: 'Could not connect to {0} on {1} host ({2}). Make sure the service is running.',
  S122: 'Dismiss',
  x11Display: 'X11 display',
  gpgAgent: 'gpg-agent',
  localHost: 'local',
  wslHost: 'WSL',
  sshHost: 'SSH',
} as const;

/** The name of a text of display forwarding. */
export type DisplayTextName = keyof typeof DISPLAY_TEMPLATES;

/** The text named `name` in the display language, filled with `values`. */
export function displayText(
  name: DisplayTextName,
  translate: Translate,
  values: readonly string[] = [],
): string {
  return filled(translate, DISPLAY_TEMPLATES[name], values);
}
