/**
 * @fileoverview The Podman machine on this host over `child_process`, with no shell: whether it is stopped, and how it
 * is started in the background. The commands come from `podman-machine.ts` alone, and the only ones run are
 * `<program> machine list --format json` and `<program> machine start`, on macOS and Windows only.
 */

import {runCaptured, startDetached, SYSTEM_TIMING} from './desktop-host.ts';
import {desktopDataOf, PODMAN_MACHINE_RECHECKS} from './docker-desktop.ts';
import {
  PODMAN_MACHINE_LIST,
  PODMAN_MACHINE_START,
  type PodmanPorts,
  podmanMachineStateOf,
} from './podman-machine.ts';

/** What the ports ask of the host: the platform, and what runs the programs. */
export interface PodmanHost {
  platform: string;
  /** Runs `program` to its end; its standard output when it exited with 0, and none otherwise. */
  run(
    program: string,
    parameters: readonly string[],
    cancellation: AbortSignal,
  ): Promise<string | undefined>;
  /** Starts `program` detached; a program that cannot be started is no failure. */
  startDetached(program: string, parameters: readonly string[]): Promise<void>;
}

/** The platforms whose Podman runs in a machine that has to be started. */
const MACHINE_PLATFORMS: readonly string[] = ['darwin', 'win32'];

/** The ports of the machine of `program` (the Podman the check ran) over `host`; none on a platform whose Podman needs no start. */
export function podmanPortsOver(
  host: PodmanHost,
  program: string,
): PodmanPorts | undefined {
  const data = MACHINE_PLATFORMS.includes(host.platform)
    ? desktopDataOf(host.platform)
    : undefined;
  if (data === undefined) {
    return undefined;
  }
  async function stateOf(cancellation: AbortSignal) {
    const text = await host.run(program, PODMAN_MACHINE_LIST, cancellation);
    return text === undefined ? undefined : podmanMachineStateOf(text);
  }
  return {
    schedule: {...data, rechecks: PODMAN_MACHINE_RECHECKS},
    stopped: async cancellation => (await stateOf(cancellation)) === 'stopped',
    running: async () =>
      (await stateOf(new AbortController().signal)) === 'running',
    start: () => host.startDetached(program, PODMAN_MACHINE_START),
    ...SYSTEM_TIMING,
  };
}

/** The ports of the Podman machine of `program` on this machine. */
export function podmanPortsOf(
  platform: string,
  program: string,
): PodmanPorts | undefined {
  return podmanPortsOver({platform, run: runCaptured, startDetached}, program);
}
