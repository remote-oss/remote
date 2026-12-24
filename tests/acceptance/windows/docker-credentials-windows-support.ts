/**
 * @fileoverview What the Windows client rows of F-1005 share (AC-23, AC-24 and AC-25): what a connection to a container
 * left of the Docker credentials, read from the container, and the answers of its newest helper from a bare `docker exec`
 * and from the integrated terminal of the connected window.
 */

import {
  HELPER_NOT_FOUND,
  containerDockerFile,
  containerDockerFolder,
  helperRun,
  helperRunInWindow,
  helpersOf,
} from './docker-credentials-support.ts';

/** The home folder of the remote user of the run's dev container image. */
const REMOTE_HOME = '/home/vscode';

/** The owner of what the product makes in the remote user's home. */
const REMOTE_OWNER = 'vscode:vscode';

/** A registry no credential is stored for. */
const UNKNOWN_REGISTRY = 'unknown.invalid';

/** The name of a helper of the product: its prefix and a version 4 UUID. */
const HELPER_NAME =
  /^docker-credential-dev-containers-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What a connection left in the container. */
export interface ConnectionReading {
  /** The mode and owner of `~/.docker`; none when it is not there. */
  folder: string | undefined;
  /** How many helpers of the product the container holds. */
  helperCount: number;
  /** Whether the newest helper's name is the prefix and a version 4 UUID. */
  newestNamed: boolean;
  /** The mode and owner of the newest helper. */
  newest: string | undefined;
  /** What the newest helper answers `get` of an unknown registry from a bare `docker exec` (F-1005 AC-15). */
  bare: {exit: number; stdout: string; stderr: string} | undefined;
  /** What it answers from the integrated terminal of the window (F-1005 AC-15). */
  terminal: {exit: number; stdout: string; stderr: string} | undefined;
}

/** What a reading holds when the connection made the folder and `helperCount` helpers, and the newest helper answers as AC-15 says. */
export function expectedReading(helperCount = 1): ConnectionReading {
  return {
    folder: `755 ${REMOTE_OWNER}`,
    helperCount,
    newestNamed: true,
    newest: '755 root:root',
    bare: {exit: 255, stdout: '', stderr: ''},
    terminal: {exit: 1, stdout: HELPER_NOT_FOUND, stderr: ''},
  };
}

/** The mode and owner of a file or folder as one text, or none when it is not there. */
function modeAndOwner(
  entry: {mode: string; owner: string} | undefined,
): string | undefined {
  return entry === undefined ? undefined : `${entry.mode} ${entry.owner}`;
}

/** The mode and owner of `~/.docker/config.json` of the container; none when it is not there. */
export async function configFileReading(
  containerId: string,
): Promise<string | undefined> {
  return modeAndOwner(await containerDockerFile(containerId, REMOTE_HOME));
}

/** The mode and owner `config.json` has when the connection wrote it. */
export const WRITTEN_FILE = `644 ${REMOTE_OWNER}`;

/** Reads what the connection of window `window` to container `containerId` left of the Docker credentials. */
export async function readConnection(
  window: string,
  containerId: string,
): Promise<ConnectionReading> {
  const helpers = await helpersOf(containerId);
  const newest = helpers.at(-1);
  const input = `${UNKNOWN_REGISTRY}\n`;
  return {
    folder: modeAndOwner(await containerDockerFolder(containerId, REMOTE_HOME)),
    helperCount: helpers.length,
    newestNamed: newest !== undefined && HELPER_NAME.test(newest.name),
    newest: modeAndOwner(newest),
    bare:
      newest === undefined
        ? undefined
        : await helperRun(containerId, newest.name, 'get', input),
    terminal:
      newest === undefined
        ? undefined
        : await helperRunInWindow(window, newest.name, 'get', input),
  };
}
