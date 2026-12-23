/**
 * @fileoverview offerPodman: with no Docker CLI and Podman installed, one information message offers
 * Podman instead of the missing-Docker dialog. "Use Podman" writes the setting in the user's settings only; "Not Now"
 * stores nothing; "Don't Ask Again" is remembered per user, and the message is then never shown.
 */

import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {IntentMemento} from '../state/timed-store.ts';

/** The global-state flag that remembers "Don't Ask Again" for this message. */
export const OFFER_PODMAN_FLAG =
  'remote-containers.providers.dontAsk.offerPodman';

/** The program the setting is set to. */
export const PODMAN_PROGRAM = 'podman';

/** The English templates of the message and its buttons. */
const OFFER_TEMPLATES = {
  message:
    "Docker isn't available, but Podman is installed. Use Podman for dev containers? This sets `dev.containers.dockerPath` to `podman` in your user settings.",
  useButton: 'Use Podman',
  notNow: 'Not Now',
  dontAsk: "Don't Ask Again",
} as const;

/** What the offer needs of the editor. */
export interface PodmanOfferPorts {
  /** The profile's global state. */
  global: IntentMemento;
  /** Shows the information message with its buttons; the chosen one, or none for a dismissal. */
  show(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Sets `dev.containers.dockerPath` to `podman` in the user's settings, and in no other scope. */
  setPodman(): PromiseLike<void>;
  translate: Translate;
  logger: Logger;
}

/**
 * Offers Podman when `podmanRuns` says it starts. `usePodman` when the setting was written and the open goes on with
 * Podman; `declined` for "Not Now", a dismissal, "Don't Ask Again", a flag already set, a Podman that does not start or
 * a setting that could not be written.
 */
export async function podmanOffer(
  ports: PodmanOfferPorts,
  podmanRuns: () => Promise<boolean>,
): Promise<'usePodman' | 'declined'> {
  if (ports.global.get(OFFER_PODMAN_FLAG) === true || !(await podmanRuns())) {
    return 'declined';
  }
  const useButton = ports.translate(OFFER_TEMPLATES.useButton);
  const dontAsk = ports.translate(OFFER_TEMPLATES.dontAsk);
  const answer = await ports.show(ports.translate(OFFER_TEMPLATES.message), [
    useButton,
    ports.translate(OFFER_TEMPLATES.notNow),
    dontAsk,
  ]);
  if (answer === dontAsk) {
    await ports.global.update(OFFER_PODMAN_FLAG, true);
  }
  if (answer !== useButton) {
    return 'declined';
  }
  try {
    await ports.setPodman();
  } catch (error) {
    ports.logger.warn(
      `dev.containers.dockerPath could not be set to podman: ${String(error)}`,
    );
    return 'declined';
  }
  ports.logger.info(
    'dev.containers.dockerPath was set to podman in the user settings',
  );
  return 'usePodman';
}
