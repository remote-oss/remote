/**
 * @fileoverview The host's side of the Git configuration copy: the two files at their fixed paths, and the one value
 * that Git's own global scope gives, `gpg.ssh.allowedSignersFile`, which follows `GIT_CONFIG_GLOBAL` and the choice
 * between the main and the XDG file as Git makes it.
 */

import {readFile} from 'node:fs/promises';
import {runHostGit} from '../relays/host-git-credential.ts';
import type {HostGitConfig} from './git-config-copy.ts';
import {readGitConfigSources} from './git-config-sources.ts';

/** How long the host's Git may take to say one value, in milliseconds. */
const VALUE_MILLISECONDS = 10_000;

/** The host's own environment and place for the copy. */
export interface HostGitConfigPlaces {
  /** The user's home folder. */
  home: string;
  /** This process's environment, as the window got it. */
  environment: Readonly<Record<string, string | undefined>>;
  /** Whether the host's paths are Windows paths. */
  windows: boolean;
}

/** The copy's view of this machine's files and Git. */
export function hostGitConfigOf(places: HostGitConfigPlaces): HostGitConfig {
  return {
    home: places.home,
    windows: places.windows,
    sources: () =>
      readGitConfigSources({
        home: places.home,
        xdgConfigHome: places.environment.XDG_CONFIG_HOME,
      }),
    async allowedSignersFile(cancellation) {
      const asked = await runHostGit(
        [
          'config',
          '--global',
          '--type=path',
          '--get',
          'gpg.ssh.allowedSignersFile',
        ],
        '',
        cancellation,
        {
          home: places.home,
          environment: places.environment,
          milliseconds: VALUE_MILLISECONDS,
        },
      );
      const value = asked.stdout.trim().replace(/^[\s\S]*[\r\n]/u, '');
      return asked.status === 0 && value !== '' ? value : undefined;
    },
    async readAllowList(file) {
      try {
        return await readFile(file);
      } catch {
        return undefined;
      }
    },
  };
}
