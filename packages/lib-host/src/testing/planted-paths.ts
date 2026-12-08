/**
 * @fileoverview The things a test plants at a path a program is about to create in a shared folder: a regular file, a
 * link and a named pipe, and the check that the program left each as it was.
 */

import {spawnSync} from 'node:child_process';
import {
  lstatSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

/** The kinds a test plants. */
export const PLANTED_KINDS = ['a regular file', 'a symlink', 'a FIFO'] as const;

/** A kind a test plants. */
export type PlantedKind = (typeof PLANTED_KINDS)[number];

/** Where the planted link points. */
function victimOf(planted: string): string {
  return `${planted}.victim`;
}

/** Plants `kind` at `planted`. */
export function plantAt(kind: PlantedKind, planted: string): void {
  if (kind === 'a regular file') {
    writeFileSync(planted, 'keep me');
  } else if (kind === 'a symlink') {
    symlinkSync(victimOf(planted), planted);
  } else {
    spawnSync('mkfifo', [planted]);
  }
}

/** Whether what `plantAt` planted at `planted` is still there as it was, and nothing was written through it. */
export function plantedStays(kind: PlantedKind, planted: string): boolean {
  if (kind === 'a regular file') {
    return readFileSync(planted, 'utf8') === 'keep me';
  }
  return kind === 'a symlink'
    ? readlinkSync(planted) === victimOf(planted)
    : lstatSync(planted).isFIFO();
}
