/**
 * @fileoverview The fixture the SSH clone rows share: the plain window on the engine host each row starts from, and the
 * host's reads of, and clean-up after, the Docker its clones make.
 */

import {type SshEngineHost} from '../windows/engine-fixture.ts';
import {inWindow, variable, waitFor} from '../windows/harness.ts';
import {
  allQuickPickRows,
  clickStatusItem,
  pressEscape,
  quickPickFacts,
} from '../windows/renderer.ts';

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
  host: Pick<SshEngineHost, 'inHost'>,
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

/** The two reopen entries of a menu or the palette, in the order the menu lists them; `prefix` is what the palette puts before a label. */
export function reopenEntries(
  labels: readonly string[],
  prefix: string,
): string[] {
  return labels.filter(
    each =>
      each === `${prefix}Reopen Folder in SSH` ||
      each === `${prefix}Reopen Folder Locally`,
  );
}

/** The labels of every row of the remote indicator's menu in window `name`, those below its fold too; Escape closes it. */
export async function wholeIndicatorMenu(name: string): Promise<string[]> {
  await clickStatusItem(name, 'status.host');
  await waitFor(
    `the remote indicator's menu in window ${name}`,
    async () => (await quickPickFacts(name)) !== undefined,
    15_000,
  );
  const labels = (await allQuickPickRows(name)).map(entry => entry.label);
  await pressEscape(name);
  await waitFor(
    `the menu of window ${name} to close`,
    async () => (await quickPickFacts(name)) === undefined,
    10_000,
  );
  return labels;
}
