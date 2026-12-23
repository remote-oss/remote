/**
 * @fileoverview What the check-and-start step needs of a provider it starts: the clock it waits by, and the three
 * things it does with the provider: asks whether it runs, starts it, and repeats a failed check on its schedule.
 */

import type {DesktopData} from './docker-desktop.ts';

/** How a started provider is waited for: how often a failed check is repeated, and for how long. */
export type RecheckSchedule = Pick<
  DesktopData,
  'recheckIntervalMilliseconds' | 'rechecks'
>;

/** The waits between the re-checks, and the time they are counted in. */
export interface Timing {
  /** Waits `milliseconds`, or less when `cancellation` ends. */
  wait(milliseconds: number, cancellation: AbortSignal): Promise<void>;
  /** The time now, in milliseconds. */
  now(): number;
}

/** A provider the step starts: Docker Desktop, or Rancher Desktop. */
export interface Starter extends Timing {
  /** How a failed check is repeated once it is started. */
  schedule: RecheckSchedule;
  /** Whether it runs now. */
  running(): Promise<boolean>;
  /** Starts it detached and in the background; a program that cannot be started is no failure of the step. */
  start(): Promise<void>;
}
