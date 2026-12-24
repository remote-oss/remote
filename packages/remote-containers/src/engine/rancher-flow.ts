/**
 * @fileoverview What follows a failed first check for Rancher Desktop (steps 3 and 4 of the provider adaptation): with Rancher Desktop
 * in use, in its containerd mode, which offers no Docker API, the containerd message; with no provider in use and Rancher
 * Desktop installed, the message that offers to start it (dockerd mode) or explains the mode (containerd). An accepted
 * start runs as the provider in use is started. Nothing is started for a mode that is not known.
 */

import {type CheckResult, startRancher} from './check-and-start.ts';
import {daemonDownText} from './docker-desktop.ts';
import {type RancherOfferPorts, rancherOffer} from './offer-rancher.ts';
import type {EngineProvider} from './providers.ts';
import type {RancherPorts} from './rancher.ts';

/** What the flow needs. */
export interface RancherFlowPorts {
  rancher: RancherPorts;
  offer: RancherOfferPorts;
}

/** The flows in flight, by the offer's ports: a check that fails beside another waits for its answer instead of asking again. */
const FLIGHTS = new WeakMap<object, Promise<'started' | 'declined'>>();

/**
 * The flow after a check that failed with `errorText` while `provider` was in use: `started` when Rancher Desktop was
 * started and the check passed, `declined` for every other end.
 */
export function rancherFlow(
  ports: RancherFlowPorts,
  provider: EngineProvider,
  errorText: string,
  check: (cancellation: AbortSignal) => Promise<CheckResult>,
  cancellation: AbortSignal,
): Promise<'started' | 'declined'> {
  const known = FLIGHTS.get(ports.offer.global);
  if (known !== undefined) {
    return known;
  }
  const flight = rancherFlowOnce(
    ports,
    provider,
    errorText,
    check,
    cancellation,
  ).finally(() => {
    FLIGHTS.delete(ports.offer.global);
  });
  FLIGHTS.set(ports.offer.global, flight);
  return flight;
}

async function rancherFlowOnce(
  ports: RancherFlowPorts,
  provider: EngineProvider,
  errorText: string,
  check: (cancellation: AbortSignal) => Promise<CheckResult>,
  cancellation: AbortSignal,
): Promise<'started' | 'declined'> {
  const {rancher, offer} = ports;
  if (
    !daemonDownText(errorText) ||
    (provider !== 'none' && provider !== 'rancher') ||
    (provider === 'none' && !(await rancher.installed()))
  ) {
    return 'declined';
  }
  const mode = await rancher.mode(cancellation);
  if (mode === undefined || (provider === 'rancher' && mode === 'moby')) {
    return 'declined';
  }
  if ((await rancherOffer(offer, mode)) !== 'startRancher') {
    return 'declined';
  }
  const ended = await startRancher(
    rancher,
    check,
    errorText,
    cancellation,
    rancher.now(),
  );
  return ended.kind === 'ok' ? 'started' : 'declined';
}
