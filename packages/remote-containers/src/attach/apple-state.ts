/**
 * @fileoverview The state of an Apple container window's container as the running containers' listing reports it, in the
 * shape a held connection compares between one resolve and the next: running, gone from the listing, or not asked.
 */

import type {EngineHost} from '../engine/engine-host.ts';
import {type AppleContainer, appleListingOf} from './apple-containers.ts';
import type {PodState} from './k8s-state.ts';

/**
 * The state of the container `target`: running when the listing of the running containers names it (the listing gives
 * no start time, so none is compared), missing when it does not, and unreachable when the listing fails.
 */
export async function inspectedAppleContainer(
  host: EngineHost,
  target: AppleContainer,
  cancellation: AbortSignal,
): Promise<PodState> {
  const listing = await appleListingOf(host, cancellation);
  if (listing.kind === 'failed') {
    return 'unreachable';
  }
  return listing.containers.some(each => each.name === target.name)
    ? {status: 'running', startedAt: ''}
    : 'missing';
}
