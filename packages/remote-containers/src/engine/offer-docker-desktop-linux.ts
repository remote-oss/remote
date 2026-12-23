/**
 * @fileoverview offerDockerDesktopLinux: on Linux, with no provider in use, a daemon that is down and Docker Desktop
 * for Linux installed, one information message offers to start it. Accepting starts it and makes it Docker's current
 * context; "Not Now" stores nothing; "Don't Ask Again" is remembered per user.
 */

import {accepted, type OfferPorts, type OfferTexts} from './provider-offer.ts';

/** The global-state flag that remembers "Don't Ask Again" for this message. */
export const OFFER_DESKTOP_LINUX_FLAG =
  'remote-containers.providers.dontAsk.offerDockerDesktopLinux';

/** The English templates of the message and the button that accepts. */
const DESKTOP_LINUX_OFFER_TEMPLATES: OfferTexts = {
  message:
    "Docker isn't running. Docker Desktop is installed. Start it for dev containers? It becomes Docker's current context.",
  accept: 'Start Docker Desktop',
};

/** Whether the user accepts starting Docker Desktop for Linux, which `installed` says is there. */
export function desktopLinuxOffered(
  ports: OfferPorts,
  installed: () => Promise<boolean>,
): Promise<boolean> {
  return accepted(
    ports,
    OFFER_DESKTOP_LINUX_FLAG,
    DESKTOP_LINUX_OFFER_TEMPLATES,
    installed,
  );
}
