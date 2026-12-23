/**
 * @fileoverview The questions of F-0202 6.4 step 4, which are asked instead of starting a provider that is not in use:
 * one information message with the button that accepts, "Not Now" and "Don't Ask Again". "Not Now" and a dismissal store
 * nothing, so the next failed check asks again; "Don't Ask Again" is remembered per user, one flag per message, and the
 * message is then never shown.
 */

import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {IntentMemento} from '../state/timed-store.ts';

/** What an offer needs of the editor: the profile's global state and the information message. */
export interface OfferEditorPorts {
  /** The profile's global state. */
  global: IntentMemento;
  /** Shows the information message with its buttons; the chosen one, or none for a dismissal. */
  show(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
}

/** What an offer needs of its surroundings. */
export interface OfferPorts extends OfferEditorPorts {
  translate: Translate;
  logger: Logger;
}

/** One offer: the global-state flag of its "Don't Ask Again", the English template of its message and of the button that accepts. */
export interface OfferKind {
  flag: string;
  message: string;
  accept: string;
}

const NOT_NOW = 'Not Now';
const DONT_ASK = "Don't Ask Again";

/**
 * Asks the offer `kind` when `available` says its provider is there, and says whether the user accepted. A flag that is
 * set asks nothing, not even whether the provider is available.
 */
export async function offerAccepted(
  ports: OfferPorts,
  kind: OfferKind,
  available: () => Promise<boolean>,
): Promise<boolean> {
  if (ports.global.get(kind.flag) === true || !(await available())) {
    return false;
  }
  const accept = ports.translate(kind.accept);
  const dontAsk = ports.translate(DONT_ASK);
  const answer = await ports.show(ports.translate(kind.message), [
    accept,
    ports.translate(NOT_NOW),
    dontAsk,
  ]);
  if (answer === dontAsk) {
    await ports.global.update(kind.flag, true);
  }
  return answer === accept;
}
