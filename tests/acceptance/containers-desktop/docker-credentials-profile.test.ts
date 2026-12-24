/**
 * @fileoverview F-1005's Windows client row on a profile the product reads the host's Docker configuration from (AC-25), card
 * #5927: the launch `containers-desktop-pf` has a `USERPROFILE` and a `DOCKER_CONFIG` of the run's, each holding `{}`, and a
 * `docker.exe` of Docker Desktop's with no Docker Desktop credential helper beside it.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {prepareDockerFolders} from '../windows/docker-credentials-support.ts';
import {
  WRITTEN_FILE,
  configFileReading,
  expectedReading,
  readConnection,
} from '../windows/docker-credentials-windows-support.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  reloadWindow,
  reopenInContainer,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

/** The folder `name` of the Windows environment names. */
function environmentFolder(name: string): string {
  const folder = process.env[name];
  if (folder === undefined) {
    throw new Error(`${name} is not set`);
  }
  return folder;
}

/** The folder of Docker Desktop's programs: its CLI, and the credential helper this row keeps off the `PATH`. */
const DESKTOP_PROGRAMS = path.join(
  environmentFolder('ProgramFiles'),
  'Docker',
  'Docker',
  'resources',
  'bin',
);

/** The program that finds a program on the `PATH`. */
const WHERE = path.join(
  environmentFolder('SystemRoot'),
  'System32',
  'where.exe',
);

/** The places `where` finds Docker Desktop's credential helper in; none when the `PATH` has no such program. */
function desktopHelperPlaces(): string[] {
  try {
    return execFileSync(WHERE, ['docker-credential-desktop'], {
      encoding: 'utf8',
    })
      .split('\r\n')
      .filter(line => line !== '');
  } catch {
    return [];
  }
}

describe('Docker credentials from the Windows profile (F-1005, card #5927)', function () {
  this.timeout(900_000);

  before(() => {
    prepareDockerFolders();
    mkdirSync(path.join(variable('USERPROFILE'), '.docker'), {
      recursive: true,
    });
    mkdirSync(variable('HARNESS_PATH_EXTRA'), {recursive: true});
    copyFileSync(
      path.join(DESKTOP_PROGRAMS, 'docker.exe'),
      path.join(variable('HARNESS_PATH_EXTRA'), 'docker.exe'),
    );
    writeFileSync(
      path.join(variable('USERPROFILE'), '.docker', 'config.json'),
      '{}',
    );
  });

  it('F-1005 AC-25 (c5927-profile): with a profile and a Docker configuration holding `{}` and no Docker Desktop helper on the PATH, every connection of the folder leaves `config.json`, one more helper, and a newest helper that answers as AC-15', async () => {
    const folder = devContainerFolder('c5927-profile', {
      name: 'c5927-profile',
    });
    let name: string | undefined;
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId] = await devContainersOf(folder);
      if (containerId === undefined) {
        throw new Error('no container of the run is labelled for the folder');
      }
      const first = {
        file: await configFileReading(containerId),
        ...(await readConnection(name, containerId)),
      };
      await reloadWindow(name);
      await connectedToContainer(name);
      const second = {
        file: await configFileReading(containerId),
        ...(await readConnection(name, containerId)),
      };
      deepStrictEqual(
        {desktopHelper: desktopHelperPlaces(), first, second},
        {
          desktopHelper: [],
          first: {file: WRITTEN_FILE, ...expectedReading(1)},
          second: {file: WRITTEN_FILE, ...expectedReading(2)},
        },
      );
    } finally {
      if (name !== undefined) {
        await closeWindow(name);
      }
      await removeContainers(folder);
    }
  });
});
