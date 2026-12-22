/**
 * @fileoverview The level of the Dev Containers log, read from `dev.containers.logLevel` at every line: `info`, `debug`
 * and `trace` as they are written, any other value as `info`, and an empty text, `null` or no value as `debug`.
 */

import type {Level} from 'lib-log';

/** The levels the setting names. */
const NAMED_LEVELS: readonly Level[] = ['info', 'debug', 'trace'];

/** The level the setting's value `value` gives. */
export function logLevelOf(value: unknown): Level {
  if (value === undefined || value === null || value === '') {
    return 'debug';
  }
  return NAMED_LEVELS.find(level => level === value) ?? 'info';
}
