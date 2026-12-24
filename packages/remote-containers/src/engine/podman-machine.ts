/**
 * @fileoverview The built-in knowledge of a Podman machine (step 6 of the provider adaptation: no setting names a
 * program or arguments of a start). Podman's documentation of `podman machine list` and `podman machine start` gives it.
 */

import type {Starter} from './start-ports.ts';

/** The arguments of `podman machine list --format json`, which prints an array of the machines with their `Name`, `Default` and `Running`. */
export const PODMAN_MACHINE_LIST = [
  'machine',
  'list',
  '--format',
  'json',
] as const;

/** The arguments of `podman machine start`: no name, so the default machine. */
export const PODMAN_MACHINE_START = ['machine', 'start'] as const;

/** Whether the machine runs; the machine is the one with `Default: true`, else the only one. */
export type PodmanMachineState = 'running' | 'stopped';

/** Whether a parsed value is an object that has properties. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The state of the machine `machine list --format json` printed as `text`; none when there is no machine or the text is not a list of machines. */
export function podmanMachineStateOf(
  text: string,
): PodmanMachineState | undefined {
  let machines: unknown;
  try {
    machines = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(machines)) {
    return undefined;
  }
  const entries = machines.filter(isRecord);
  const machine =
    entries.find(entry => entry.Default === true) ??
    (entries.length === 1 ? entries[0] : undefined);
  if (machine === undefined || typeof machine.Running !== 'boolean') {
    return undefined;
  }
  return machine.Running ? 'running' : 'stopped';
}

/** A Podman machine on this host: whether it is stopped, and the start, re-check and wait that the start loop takes. */
export interface PodmanPorts extends Starter {
  /** Whether the machine exists and is not running; a missing machine, a failing list or text that is not a list is no stopped machine. */
  stopped(cancellation: AbortSignal): Promise<boolean>;
}
