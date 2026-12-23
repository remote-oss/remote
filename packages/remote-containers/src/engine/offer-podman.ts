/**
 * @fileoverview offerPodman: with no Docker CLI and Podman installed, one information message offers
 * Podman instead of the missing-Docker dialog. "Use Podman" writes the setting in the user's settings only; "Not Now"
 * stores nothing; "Don't Ask Again" is remembered per user, and the message is then never shown.
 */

import type {Logger} from 'lib-log';
import {accepted, type OfferPorts, type OfferTexts} from './provider-offer.ts';

/** The global-state flag that remembers "Don't Ask Again" for this message. */
export const OFFER_PODMAN_FLAG =
  'remote-containers.providers.dontAsk.offerPodman';

/** The program the setting is set to. */
export const PODMAN_PROGRAM = 'podman';

/** The English templates of the message and the button that accepts. */
const PODMAN_OFFER_TEMPLATES: OfferTexts = {
  message:
    "Docker isn't available, but Podman is installed. Use Podman for dev containers? This sets `dev.containers.dockerPath` to `podman` in your user settings.",
  accept: 'Use Podman',
};

/** What the offer needs of the editor. */
export interface PodmanOfferPorts extends OfferPorts {
  /** Sets `dev.containers.dockerPath` to `podman` in the user's settings, and in no other scope. */
  setPodman(): PromiseLike<void>;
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
  if (
    !(await accepted(
      ports,
      OFFER_PODMAN_FLAG,
      PODMAN_OFFER_TEMPLATES,
      podmanRuns,
    ))
  ) {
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
