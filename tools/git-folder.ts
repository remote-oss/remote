/**
 * @fileoverview The run's search path without Git for Windows: a launch that must find no Git client takes off every
 * entry that leads under Git's folder in Program Files, as the probe of platform run 47561597107 (step 6) did.
 */

import path from 'node:path';

/**
 * `searchPath` without the entries under `<programFiles>\Git\`, compared without regard to case or a trailing
 * separator; the search path as it is on any platform but Windows, or when `programFiles` is empty.
 */
export function withoutGit(
  searchPath: string,
  platform: string,
  programFiles: string,
): string {
  if (platform !== 'win32' || programFiles === '') {
    return searchPath;
  }
  const root =
    `${path.win32.join(programFiles, 'Git').replace(/[\\/]+$/, '')}\\`.toLowerCase();
  return searchPath
    .split(';')
    .filter(
      entry =>
        entry === '' ||
        !`${entry.replace(/[\\/]+$/, '')}\\`.toLowerCase().startsWith(root),
    )
    .join(';');
}
