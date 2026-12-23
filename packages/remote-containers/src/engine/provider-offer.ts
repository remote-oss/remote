/**
 * @fileoverview The question of an offer of a provider: one information message with the offer's own button, "Not Now"
 * and "Don't Ask Again". "Not Now" and a dismissal store nothing; "Don't Ask Again" is remembered per user, in the
 * profile's global state, and the message is then never shown.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {IntentMemento} from '../state/timed-store.ts';

/** The English templates of the buttons every offer has. */
const COMMON_TEMPLATES = {
  notNow: 'Not Now',
  dontAsk: "Don't Ask Again",
} as const;

/** What an offer needs of the editor. */
export interface OfferPorts {
  /** The profile's global state. */
  global: IntentMemento;
  /** Shows the information message with its buttons; the chosen one, or none for a dismissal. */
  show(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  translate: Translate;
}

/** What one offer says: the message and the button that accepts. */
export interface OfferTexts {
  message: string;
  accept: string;
}

/**
 * Whether the user accepts the offer: false at once when the global-state `flag` is set or `available` says the
 * provider is not there; otherwise the message is shown, and "Don't Ask Again" sets the flag.
 */
export async function accepted(
  ports: OfferPorts,
  flag: string,
  offer: OfferTexts,
  available: () => Promise<boolean>,
): Promise<boolean> {
  if (ports.global.get(flag) === true || !(await available())) {
    return false;
  }
  const accept = ports.translate(offer.accept);
  const dontAsk = ports.translate(COMMON_TEMPLATES.dontAsk);
  const answer = await ports.show(ports.translate(offer.message), [
    accept,
    ports.translate(COMMON_TEMPLATES.notNow),
    dontAsk,
  ]);
  if (answer === dontAsk) {
    await ports.global.update(flag, true);
  }
  return answer === accept;
}
