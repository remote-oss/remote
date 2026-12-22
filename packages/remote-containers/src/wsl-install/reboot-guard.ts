/**
 * @fileoverview The memory of a reboot that Install Docker in WSL asked for: the start time of the boot it asked in is
 * kept, and while the machine runs that same boot the reboot is still owed.
 */

/** How far two readings of one boot's start may differ: the clock and the uptime are read at slightly different times. */
const SAME_BOOT_MILLISECONDS = 120_000;

/** What the guard reads and keeps. */
export interface RebootGuardPorts {
  /** The time now, in milliseconds. */
  now(): number;
  /** The seconds the machine has been up. */
  uptimeSeconds(): number;
  /** The start time of the boot a reboot was asked in, when one was. */
  read(): number | undefined;
  write(bootTime: number): void;
}

/** The start time of the running boot, in milliseconds. */
function bootTimeOf(ports: RebootGuardPorts): number {
  return ports.now() - ports.uptimeSeconds() * 1000;
}

/** Whether a reboot was asked for in the boot that is running. */
export function rebootOwed(ports: RebootGuardPorts): boolean {
  const asked = ports.read();
  return (
    asked !== undefined &&
    Math.abs(bootTimeOf(ports) - asked) < SAME_BOOT_MILLISECONDS
  );
}

/** Keeps that a reboot was asked for in the boot that is running. */
export function rememberRebootAsked(ports: RebootGuardPorts): void {
  ports.write(bootTimeOf(ports));
}
