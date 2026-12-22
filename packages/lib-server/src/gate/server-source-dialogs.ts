/**
 * @fileoverview The texts of the two dialogs of a missing or unusable server download location: the editor has none
 * for its server builds, or the user's URL template for them is not usable. The dialogs offer to open the setting
 * that holds the template, whose key the extension names.
 */

import {filled, type Translate} from './dialog-text.ts';

/** The two dialogs of a missing or unusable server download location, which have no string id yet. */
export const SERVER_SOURCE_TEMPLATES = {
  noServerSource:
    "{2} knows no download location for the server of {0}. Set {1} to a URL template for this editor's server builds.",
  invalidServerTemplate:
    'The value of {1} is not a usable server download URL template: {3}.',
  openSetting: 'Open Setting',
} as const;

/** What the texts of the source dialogs name. */
export interface ServerSourceNames {
  /** The editor's application name. */
  applicationName: string;
  /** The extension's display name. */
  displayName: string;
  /** The key of the setting that holds the download URL template. */
  settingKey: string;
}

/** The text of the dialog for a source the editor lacks (`noServerSource`) or a template that is not usable (`invalidServerTemplate`, with the reason). */
export function serverSourceText(
  kind: 'noServerSource' | 'invalidServerTemplate',
  translate: Translate,
  names: ServerSourceNames,
  reason: string,
): string {
  return filled(translate, SERVER_SOURCE_TEMPLATES[kind], [
    names.applicationName,
    names.settingKey,
    names.displayName,
    reason,
  ]);
}

/** The label of the button that opens the setting. */
export function openSettingLabel(translate: Translate): string {
  return filled(translate, SERVER_SOURCE_TEMPLATES.openSetting);
}
