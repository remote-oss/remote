/**
 * @fileoverview The row a Container Tools menu hands to the two row commands : the argument is untrusted,
 * since any extension can run the command with any value, so only a full container id or a Docker volume name is used.
 */

/** A container's full id. */
const CONTAINER_ID = /^[0-9a-f]{64}$/u;

/** The form of a Docker volume name. */
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

/** The property that holds the element of a row in the argument of another extension's tree view. */
const ELEMENT_KEY = '_item';

/** The element a tree view of another extension hands to its row command, as far as these commands read it. */
function itemOf(argument: unknown): Record<string, unknown> | undefined {
  if (typeof argument !== 'object' || argument === null) {
    return undefined;
  }
  const item = (argument as Record<string, unknown>)[ELEMENT_KEY];
  return typeof item === 'object' && item !== null
    ? (item as Record<string, unknown>)
    : undefined;
}

/** The full id of the container of a row, or none when the argument is not a usable row: the command is then its palette twin. */
export function viewletContainerIdOf(argument: unknown): string | undefined {
  const full = itemOf(argument)?.id;
  return typeof full === 'string' && CONTAINER_ID.test(full) ? full : undefined;
}

/** The name of the volume of a row, or none when the argument is not a usable row. */
export function viewletVolumeNameOf(argument: unknown): string | undefined {
  const name = itemOf(argument)?.name;
  return typeof name === 'string' && VOLUME_NAME.test(name) ? name : undefined;
}
