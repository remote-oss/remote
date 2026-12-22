/**
 * @fileoverview The question the user is asked before a server that comes under licence terms is installed: a modal
 * information message with the extension's own wording and the address of the terms, and one button, Accept and
 * Continue. Only that button accepts; everything else, including the editor's Cancel and closing the modal, cancels.
 */

import {answeredOrAborted, filled, type Translate} from './dialog-text.ts';
import type {LicenceModal, ModalAnswer} from './licence-gate.ts';

/** What the editor shows. */
export interface LicenceDialogPort {
  /** A modal information message with the detail and the extension's one item; resolves with the item, or nothing for the editor's Cancel, Escape or X. */
  showModal(
    message: string,
    detail: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
}

/** The names the modal's texts use. */
export interface LicenceNames {
  /** The extension's display name. */
  displayName: string;
  /** Where the server is installed, as the text says it: `on this host` for Remote - SSH, `in this distro` for Remote - WSL. */
  hostPlace: 'on this host' | 'in this distro';
}

/** The texts of the modal. */
const LICENCE_TEMPLATES = {
  serverLicenseMessage: "Accept the server's licence terms?",
  serverLicenseDetail:
    'The server {0} installs or starts on this host is distributed under licence terms of its own, which {0} does not accept for you. Read them at {1} before you continue. "Accept and Continue" accepts them for this profile; the choice is remembered for this profile.',
  serverLicenseDetailDistro:
    'The server {0} installs or starts in this distro is distributed under licence terms of its own, which {0} does not accept for you. Read them at {1} before you continue. "Accept and Continue" accepts them for this profile; the choice is remembered for this profile.',
  acceptAndContinue: 'Accept and Continue',
} as const;

/** The modal over `dialog`, with the texts in the display language. */
export function licenceModalOf(
  dialog: LicenceDialogPort,
  translate: Translate,
  names: LicenceNames,
): LicenceModal {
  const accept = filled(translate, LICENCE_TEMPLATES.acceptAndContinue);
  return {
    askUser: async (termsUrl, cancellation): Promise<ModalAnswer> => {
      if (cancellation.aborted) {
        return 'cancel';
      }
      const answered = Promise.resolve(
        dialog.showModal(
          filled(translate, LICENCE_TEMPLATES.serverLicenseMessage),
          filled(
            translate,
            names.hostPlace === 'on this host'
              ? LICENCE_TEMPLATES.serverLicenseDetail
              : LICENCE_TEMPLATES.serverLicenseDetailDistro,
            [names.displayName, termsUrl],
          ),
          [accept],
        ),
      ).then(
        (chosen): ModalAnswer => (chosen === accept ? 'accept' : 'cancel'),
        // A modal that cannot be shown is no acceptance.
        (): ModalAnswer => 'cancel',
      );
      return answeredOrAborted(answered, cancellation, 'cancel');
    },
  };
}
