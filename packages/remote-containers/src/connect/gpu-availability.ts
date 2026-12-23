/**
 * @fileoverview The value of `dev.containers.gpuAvailability`, which the CLI's `up` takes as `--gpu-availability`.
 */

/**
 * The user's value as text: a value outside `all`, `detect` and `none`, a non-string one among them, goes as written,
 * for the CLI to refuse before it makes a container.
 */
export function gpuAvailabilityOf(value: unknown): string {
  return String(value);
}
