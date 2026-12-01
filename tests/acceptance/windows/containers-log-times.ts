/**
 * @fileoverview The Dev Containers log with its time stamps (card #3566): the lines the rows read are stripped of them,
 * and a row that asks how long a step of a connect took needs the times of its lines. The log and the
 * harness read the same machine's clock.
 */

import {readFileSync} from 'node:fs';
import {variable} from './harness.ts';

/** The time of a stamped log line (`2026-12-01T15:11:58.980Z [info] …`) in milliseconds since the epoch, or none. */
export function lineTimeOf(line: string): number | undefined {
  const stamp = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)/u.exec(line)?.[1];
  const time = stamp === undefined ? Number.NaN : Date.parse(stamp);
  return Number.isNaN(time) ? undefined : time;
}

/** The lines of the Dev Containers log, with their time stamps, written from `fromMs` to `toMs` (milliseconds since the epoch). */
export function stampedContainersLogBetween(
  fromMs: number,
  toMs: number,
): string[] {
  return readFileSync(variable('REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG'), 'utf8')
    .split('\n')
    .filter(line => {
      const time = lineTimeOf(line);
      return time !== undefined && time >= fromMs && time <= toMs;
    })
    .map(line => line.slice(0, 220));
}
