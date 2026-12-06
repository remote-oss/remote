/**
 * @fileoverview The bind a fixture's second engine makes of a shared folder (card #4509): the engine is a Linux daemon
 * with no translation of Windows paths, so a folder of a Windows client reaches it as the path of the same folder in
 * the WSL distro that holds the engine, and a `C:\...` source or target is refused ("invalid mode").
 */

/** The path of `folder` as a Linux engine reads it: a drive path `C:\a\b` is `/mnt/c/a/b` in the WSL distro, any other path is itself. */
export function enginePathOf(folder: string): string {
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(folder);
  if (drive === null) {
    return folder;
  }
  return `/mnt/${String(drive[1]).toLowerCase()}/${String(drive[2]).replaceAll('\\', '/')}`;
}

/** The `-v` argument that mounts `folder` into the engine's container at the same path the engine reads. */
export function sharedBindOf(folder: string): string {
  const path = enginePathOf(folder);
  return `${path}:${path}`;
}
