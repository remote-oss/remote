/**
 * @fileoverview acceptance-weights: where the parts table's weights live, and when a measured weight is drift against
 * its entry. tools/acceptance-parts.ts's `--check` names drift from job logs, and the file-times reporter warns of it in
 * the run itself; this module reaches neither the launches nor the reporter, so both can use it (#4406).
 */

import path from 'node:path';
import {REPOSITORY_ROOT} from './repository.ts';

/** Where the measured minutes live. */
export const PARTS_TABLE = path.join(
  REPOSITORY_ROOT,
  'tools',
  'acceptance-parts.json',
);

/**
 * How far over its entry a measured weight is drift: more than `DRIFT_FACTOR` times the entry, and at least
 * `DRIFT_FLOOR_MINUTES` more, so a file of a few seconds measured at a few more is not one.
 */
const DRIFT_FACTOR = 2;

/** The least that drift adds to an entry, in minutes. */
const DRIFT_FLOOR_MINUTES = 1;

/** Whether `measured` minutes are drift against an entry of `stated` minutes. */
export function drifted(stated: number, measured: number): boolean {
  return (
    measured > stated * DRIFT_FACTOR && measured - stated >= DRIFT_FLOOR_MINUTES
  );
}
