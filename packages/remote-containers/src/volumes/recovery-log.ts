/**
 * @fileoverview The log of the attempt that failed, handed to the Recovery Container window that opens for its volume:
 * one file of the extension's own storage for each volume, taken once by the window that gets to it first, so a reload
 * of the window does not open the log again.
 */

import {
  type HandoffKind,
  leaveHandoff,
  takeHandoff,
} from '../state/handoffs.ts';

/** The key under which an earlier version kept these handoffs in the global state: none did, so nothing is ever there. */
export const RECOVERY_LOG_HANDOFFS_KEY =
  'remote-oss.remote-containers.recoveryLogHandoffs';

/** What a handoff holds: the path of the log on this machine. */
interface RecoveryLog {
  logFile: string;
}

/** The shape a stored log has. */
export function isRecoveryLog(value: unknown): value is RecoveryLog {
  const record = value as Record<string, unknown> | null;
  return (
    typeof record === 'object' &&
    record !== null &&
    typeof record.logFile === 'string'
  );
}

/** The handoffs of logs. */
export type RecoveryLogHandoffs = HandoffKind<RecoveryLog>;

/** Leaves `logFile` for the recovery window of the volume `volumeName`; rejects when the write fails. */
export function leaveRecoveryLog(
  handoffs: RecoveryLogHandoffs,
  volumeName: string,
  logFile: string,
): Promise<void> {
  return leaveHandoff(handoffs, volumeName, {logFile});
}

/** The log left for the recovery window of `volumeName`, once; undefined when none was left or it expired. */
export function takeRecoveryLog(
  handoffs: RecoveryLogHandoffs,
  volumeName: string,
): string | undefined {
  return takeHandoff(handoffs, volumeName)?.value.logFile;
}
