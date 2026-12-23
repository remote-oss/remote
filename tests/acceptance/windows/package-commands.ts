/**
 * @fileoverview The files of the Dev Containers package that the rows read, and the commands it contributes without
 * registering them at activation.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';

/** The text of the package's own file `name`. */
export function packageText(name: string): string {
  return readFileSync(
    path.join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'packages',
      'remote-containers',
      name,
    ),
    'utf8',
  );
}

/** The package's own file `name`, parsed. */
export function packageFile(name: string): unknown {
  return JSON.parse(packageText(name));
}

/** The commands that are contributed and registered only once the Dev Containers view has loaded, which needs the proposed API. */
export const DEFERRED_COMMANDS = [
  'remote-containers.openInformationAboutMountPerformance',
];

/** The commands Dev Containers contributes for a menu or a key and never registers: identifiers.json's own list. */
export const UNREGISTERED_COMMANDS = (
  packageFile('identifiers.json') as {unregisteredCommands: string[]}
).unregisteredCommands;
