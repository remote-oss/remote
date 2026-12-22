/**
 * @fileoverview What the rows that read the daemon's volumes and containers share: the docker call, the labels of an
 * object, the containers that carry a label, a volume made or removed, and the window a reload made.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {activations} from '../windows/folder-windows.ts';
import {waitFor, windowNames} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The labels of a Docker object, by key. */
export type Labels = Record<string, string>;

/** Runs `docker` with `argv` and gives its stdout, trimmed. */
export async function docker(...argv: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.trim();
}

/** The labels of `name`, as they are set on the daemon. */
export async function volumeLabels(name: string): Promise<Labels> {
  return JSON.parse(
    await docker('volume', 'inspect', '--format', '{{json .Labels}}', name),
  ) as Labels;
}

/** The labels of the container `containerId`, by key. */
export async function containerLabels(containerId: string): Promise<Labels> {
  return JSON.parse(
    await docker('inspect', '--format', '{{json .Config.Labels}}', containerId),
  ) as Labels;
}

/** The containers, in any state, that carry `label`, as their ids. */
export async function containersWith(label: string): Promise<string[]> {
  const stdout = await docker('ps', '-a', '-q', '--filter', `label=${label}`);
  return stdout === '' ? [] : stdout.split('\n');
}

/** Creates `name` on the daemon with each of `labels`, in order. */
export async function createVolume(
  name: string,
  labels: Labels = {},
): Promise<void> {
  const argv = ['volume', 'create'];
  for (const [key, value] of Object.entries(labels)) {
    argv.push('--label', `${key}=${value}`);
  }
  argv.push(name);
  await execFileAsync('docker', argv);
}

/** Removes `name`, silently when it was already gone. */
export async function removeVolume(name: string): Promise<void> {
  await execFileAsync('docker', ['volume', 'rm', '-f', name]).catch(
    () => undefined,
  );
}

/** Removes every container of `volume`: those its label names and those that mount it, as a window left on a pick keeps one; a removal the engine already runs is left to finish. */
export async function removeContainers(volume: string): Promise<void> {
  const labelled = await containersWith(
    `vsch.local.repository.volume=${volume}`,
  );
  const mounting = (await docker('ps', '-aq', '--filter', `volume=${volume}`))
    .split('\n')
    .filter(line => line !== '');
  const containerIds = [...new Set([...labelled, ...mounting])];
  if (containerIds.length > 0) {
    await execFileAsync('docker', ['rm', '-f', ...containerIds]).catch(
      (failure: unknown) => {
        if (!String(failure).includes('already in progress')) {
          throw failure;
        }
      },
    );
  }
}

/**
 * The name the window reloaded from `before` takes once its folder is known: a name whose agent activated after
 * `baseline`, so a window of an earlier row that was closed or is closing is never taken for it.
 */
export async function reloadedName(
  before: string,
  baseline: readonly string[],
): Promise<string> {
  const activated = new Map<string, number>();
  for (const name of baseline) {
    activated.set(name, activations(name));
  }
  function reloaded(): string | undefined {
    return windowNames().find(
      name => name !== before && activations(name) > (activated.get(name) ?? 0),
    );
  }
  await waitFor(
    `a window other than ${before}`,
    () => reloaded() !== undefined,
    60_000,
  );
  return String(reloaded());
}
