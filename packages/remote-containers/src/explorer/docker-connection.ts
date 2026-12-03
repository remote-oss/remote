/**
 * @fileoverview The connection the window's Docker views see, which isn't always the one the window holds.
 */

import type {HeldConnection} from '../connect/connector.ts';

/**
 * The connection the window's Docker views see: none in a pod window, whose target no Docker command reads, so that they
 * show what an unconnected window shows.
 */
export function dockerConnectionOf(
  held: HeldConnection | undefined,
): HeldConnection | undefined {
  return held?.podWindow === true ? undefined : held;
}
