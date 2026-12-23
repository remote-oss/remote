/**
 * @fileoverview offerRancher and rancherContainerd (step 4 of the provider adaptation): with no provider in use and the daemon down, Rancher
 * Desktop installed, one information message instead of a start. In its dockerd mode "Start Rancher Desktop" starts it
 * as the provider in use is started; in its containerd mode, which offers no Docker API, "Learn More" opens its
 * documentation and nothing is started or changed.
 */

import type {RancherMode} from './rancher.ts';
import {accepted, type OfferPorts, type OfferTexts} from './provider-offer.ts';

/** The global-state flag that remembers "Don't Ask Again" for the message that offers to start Rancher Desktop. */
export const OFFER_RANCHER_FLAG =
  'remote-containers.providers.dontAsk.offerRancher';

/** The global-state flag that remembers "Don't Ask Again" for the message about its containerd mode. */
export const RANCHER_CONTAINERD_FLAG =
  'remote-containers.providers.dontAsk.rancherContainerd';

/** Rancher Desktop's documentation of its container engine setting, where its mode is chosen. */
export const RANCHER_ENGINE_DOCUMENTATION =
  'https://docs.rancherdesktop.io/ui/preferences/container-engine/general';

/** The English templates of the two messages (3.4a) and of their buttons that accept. */
const OFFER_RANCHER_TEMPLATES: OfferTexts = {
  message:
    "Docker isn't running, and Docker Desktop isn't installed. Rancher Desktop is installed. Start it for dev containers?",
  accept: 'Start Rancher Desktop',
};
const RANCHER_CONTAINERD_TEMPLATES: OfferTexts = {
  message:
    "Rancher Desktop is set to use containerd. Dev Containers needs its dockerd (moby) engine; you can switch it in Rancher Desktop's preferences.",
  accept: 'Learn More',
};

/** What the offers need of the editor, besides the message. */
export interface RancherOfferPorts extends OfferPorts {
  /** Opens `RANCHER_ENGINE_DOCUMENTATION`. */
  openDocumentation(): PromiseLike<unknown>;
}

/** Whether a message is always available: Rancher Desktop was found installed before it was asked. */
function always(): Promise<boolean> {
  return Promise.resolve(true);
}

/**
 * Offers Rancher Desktop as its `mode` says: `startRancher` when the user chose to start it, and `declined` for every other
 * answer, for a flag already set, and for the containerd message, whose "Learn More" opens the documentation and
 * starts nothing.
 */
export async function rancherOffer(
  ports: RancherOfferPorts,
  mode: RancherMode,
): Promise<'startRancher' | 'declined'> {
  if (mode === 'moby') {
    return (await accepted(
      ports,
      OFFER_RANCHER_FLAG,
      OFFER_RANCHER_TEMPLATES,
      always,
    ))
      ? 'startRancher'
      : 'declined';
  }
  if (
    await accepted(
      ports,
      RANCHER_CONTAINERD_FLAG,
      RANCHER_CONTAINERD_TEMPLATES,
      always,
    )
  ) {
    await ports.openDocumentation();
  }
  return 'declined';
}
