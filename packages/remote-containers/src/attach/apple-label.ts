/**
 * @fileoverview The text an Apple container window shows after its folder: the container's name, then its image
 * reference in parentheses.
 */

import type {AppleContainer} from './apple-containers.ts';

/** The label of the window attached to `target`. */
export function appleLabelOf(target: AppleContainer): string {
  return `${target.name} (${target.image})`;
}
