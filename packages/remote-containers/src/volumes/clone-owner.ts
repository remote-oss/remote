/**
 * @fileoverview The owner of a volume clone: the bootstrap container clones as root, so the dev container's setup gives
 * the workspaces folder and the clone to the remote user and its primary group before any lifecycle command runs
 * (the volume clone). Links are never followed (`-h`): the clone is untrusted, and a link in it must not make root give
 * the user the file it names. A failure is logged and does not stop the connect.
 */

import type {Logger} from 'lib-log';
import {type EngineStepPorts, stepOf} from './engine-step.ts';

/** The folder every volume's clones are in, whose own owner is the user's too. */
const WORKSPACES = '/workspaces';

/** The arguments of one command run in `container` as root. */
export function asRoot(
  container: string,
  command: readonly string[],
): string[] {
  return ['exec', '-u', 'root', container, ...command];
}

/** The id `option` (`-u` or `-g`) of `user` in `container`, or why it could not be read. */
async function idOf(
  ports: EngineStepPorts,
  container: string,
  user: string,
  option: '-u' | '-g',
): Promise<string | {failure: string}> {
  const read = await stepOf(
    ports,
    asRoot(container, ['id', option, '--', user]),
  );
  if (!read.succeeded) {
    return {failure: read.detail};
  }
  const printed = read.stdout.trim();
  return /^\d+$/.test(printed) ? printed : {failure: `the id is "${printed}"`};
}

/**
 * Gives `/workspaces` and the clone in `folder` to `user` and its primary group in the dev container `container`: the
 * parent folder alone (a named volume holds other repositories, which stay as they are), the clone with everything under
 * it. The modes are not changed.
 */
export async function handCloneTo(
  ports: EngineStepPorts & {logger: Logger},
  container: string,
  user: string,
  folder: string,
): Promise<void> {
  function unread(failure: string): void {
    ports.logger.warn(
      `the owner of ${folder} was not changed: the ids of ${user} could not be read: ${failure}`,
    );
  }
  const userId = await idOf(ports, container, user, '-u');
  if (typeof userId !== 'string') {
    unread(userId.failure);
    return;
  }
  const groupId = await idOf(ports, container, user, '-g');
  if (typeof groupId !== 'string') {
    unread(groupId.failure);
    return;
  }
  const owner = `${userId}:${groupId}`;
  const parent = folder.slice(0, folder.lastIndexOf('/'));
  const steps: Array<readonly string[]> = [
    ...(parent === WORKSPACES
      ? [['chown', '-h', owner, '--', WORKSPACES]]
      : []),
    ['chown', '-hR', owner, '--', folder],
  ];
  for (const step of steps) {
    const changed = await stepOf(ports, asRoot(container, step));
    if (!changed.succeeded) {
      ports.logger.warn(
        `the owner of ${String(step.at(-1))} was not changed: ${changed.detail}`,
      );
      return;
    }
  }
  ports.logger.info(`${folder} now belongs to ${user} (${owner})`);
}
