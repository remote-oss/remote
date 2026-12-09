import {deepStrictEqual} from 'node:assert';
import {
  type RebootGuardPorts,
  rebootOwed,
  rememberRebootAsked,
} from '../../../src/wsl-install/reboot-guard.ts';

/** A machine that has been up `uptime` seconds at `now`, with whatever the guard kept. */
function machine(now: number, uptime: number, kept?: number) {
  let stored = kept;
  const ports: RebootGuardPorts = {
    now: () => now,
    uptimeSeconds: () => uptime,
    read: () => stored,
    write: bootTime => {
      stored = bootTime;
    },
  };
  return {ports, stored: () => stored};
}

describe('the memory of a reboot that was asked for', () => {
  it('F-0204 7.E7: a reboot asked for is owed while the same boot runs, and not owed after another boot or when none was asked for', () => {
    const asked = machine(1_000_000, 500);
    rememberRebootAsked(asked.ports);
    const sameBoot = machine(1_600_000, 1100, asked.stored());
    const nextBoot = machine(2_000_000, 30, asked.stored());
    deepStrictEqual(
      [
        rebootOwed(asked.ports),
        rebootOwed(sameBoot.ports),
        rebootOwed(nextBoot.ports),
        rebootOwed(machine(1_000_000, 500).ports),
      ],
      [true, true, false, false],
    );
  });
});
