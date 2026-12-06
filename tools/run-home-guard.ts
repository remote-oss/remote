/**
 * @fileoverview The guard the SSH configuration file rows share: the process's home must be the run's own home folder,
 * the one the launch gives the window, so that no row can touch the account's real files.
 */

import path from 'node:path';

/**
 * Throws unless `homedirValue` is the `home` folder of the run's own folder, naming both. On Windows `os.homedir()`
 * reads USERPROFILE and not HOME, so a dispatch there would otherwise leave the rows to delete the account's real
 * `.ssh`; an unset run folder refuses as well.
 */
export function guardRunHome(homedirValue: string, runFolder: string): void {
  if (runFolder === '') {
    throw new Error(
      `the run's folder is not set; the rows would act on the home ${homedirValue}`,
    );
  }
  const runHome = path.join(runFolder, 'home');
  if (homedirValue !== runHome) {
    throw new Error(
      `the rows need the run's own home: the home is ${homedirValue}, not ${runHome}`,
    );
  }
}
