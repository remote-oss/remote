/**
 * @fileoverview The fixture the SSH clone rows share: the plain window on the engine host each row starts from, and the
 * host's reads of, and clean-up after, the Docker its clones make.
 */

import {type SshEngineHost} from '../windows/engine-fixture.ts';
import {inWindow, variable, waitFor} from '../windows/harness.ts';

/** The window on the host each row starts from. */
export const ORIGIN = 'c5025-ssh-origin';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;

/** Opens the plain window `ORIGIN` on `host` and waits until it reads its folder. */
export async function originWindow(host: SshEngineHost): Promise<void> {
  await host.inHost('mkdir', '-p', `/home/engine/${ORIGIN}`);
  await host.open(ORIGIN);
  await waitFor(
    'the window to read its folder',
    () =>
      inWindow(ORIGIN, 'acceptance.agent.statFolder').then(
        () => true,
        () => false,
      ),
    WINDOW_READS_FOLDER_MILLISECONDS,
  );
}

/** The host's lines of `docker` for `argv`, without empty ones. */
export async function hostLines(
  host: SshEngineHost,
  ...argv: string[]
): Promise<string[]> {
  return (await host.inHost('docker', ...argv))
    .split('\n')
    .filter(line => line !== '');
}

/** Removes the host's containers and volumes of the clone of `url`. */
export async function removeHostClone(
  host: SshEngineHost,
  url: string,
): Promise<void> {
  await host
    .inHost(
      'sh',
      '-c',
      `docker rm -f $(docker ps -aq --filter label=vsch.local.repository=${url}) $(docker ps -aq --filter label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}); docker volume rm -f $(docker volume ls -q --filter label=vsch.local.repository=${url})`,
    )
    .catch(() => undefined);
}
