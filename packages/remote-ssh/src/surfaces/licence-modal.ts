/**
 * @fileoverview Remote - SSH's licence modal: the lifted one of lib-server, with the place named as `on this host`.
 */

import {
  type LicenceDialogPort,
  licenceModalOf as serverLicenceModalOf,
  type LicenceModal,
  type Translate,
} from 'lib-server';

export type {LicenceDialogPort} from 'lib-server';

/** The names the modal's texts use. */
export interface LicenceNames {
  /** The extension's display name. */
  displayName: string;
}

/** The modal over `dialog`, with the texts in the display language. */
export function licenceModalOf(
  dialog: LicenceDialogPort,
  translate: Translate,
  names: LicenceNames,
): LicenceModal {
  return serverLicenceModalOf(dialog, translate, {
    displayName: names.displayName,
    hostPlace: 'on this host',
  });
}
