/**
 * @fileoverview The public computation of `${devcontainerId}`, which the rows of F-0304 compare a container's value with.
 */

import {createHash} from 'node:crypto';

/** The 52 characters the public computation gives for the id labels: base 32 of the SHA-256 of their sorted JSON. */
export function devcontainerIdOf(
  labels: Readonly<Record<string, string>>,
): string {
  const sorted = Object.fromEntries(
    Object.entries(labels).sort(([first], [second]) =>
      first < second ? -1 : 1,
    ),
  );
  const digest = createHash('sha256')
    .update(JSON.stringify(sorted))
    .digest('hex');
  return BigInt(`0x${digest}`).toString(32).padStart(52, '0');
}
