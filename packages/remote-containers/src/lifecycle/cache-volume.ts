/**
 * @fileoverview Whether a container this run creates mounts the `vscode` volume, from the effective value of
 * `dev.containers.cacheVolume` (the user's key, else the deprecated `remote.containers.cacheVolume`, else true). A
 * value that is set decides by its truthiness (BR-15): `0` mounts nothing and the string `"false"` mounts.
 */

/** Whether the effective `cacheVolume` value, as the setting holds it, mounts the volume. */
export function cacheVolumeOf(effective: unknown): boolean {
  return Boolean(effective);
}
