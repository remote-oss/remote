/**
 * @fileoverview The reading a progress row gives the lines a bootstrap run printed: which step's percents they are, the
 * shape a good download's percents have, and what a failed fetch's block holds.
 */

import {parseResult} from '../../src/index.ts';

/** The percents of one progress step a run printed, in order. */
function stepPercents(lines: readonly string[], step: string): number[] {
  return lines.flatMap(line => {
    const match = new RegExp(
      `^remote-oss-server-progress ${step} (\\d+)$`,
    ).exec(line);
    return match?.[1] === undefined ? [] : [Number(match[1])];
  });
}

/** The unpack percents a run printed, in order. */
export function unpackPercents(lines: readonly string[]): number[] {
  return stepPercents(lines, 'unpack');
}

/** The download percents a run printed, in order. */
export function downloadPercents(lines: readonly string[]): number[] {
  return stepPercents(lines, 'download');
}

/**
 * The shape a good download's percents have: where they start and end, that one sits between them, that no step is
 * under five points, and that none reaches 100 before the end.
 */
export function downloadShape(
  percents: readonly number[],
): Array<number | boolean | undefined> {
  const gaps = percents
    .slice(1)
    .map((percent, index) => percent - (percents[index] ?? percent));
  return [
    percents.at(0),
    percents.at(-1),
    percents.length >= 3,
    gaps.every(span => span >= 5),
    percents.slice(0, -1).every(percent => percent < 100),
  ];
}

/** Whether every download line comes before the first unpack line. */
export function downloadsBeforeUnpack(lines: readonly string[]): boolean {
  const lastDownload = lines.reduce(
    (last, line, index) =>
      line.startsWith('remote-oss-server-progress download') ? index : last,
    -1,
  );
  return lastDownload < lines.indexOf('remote-oss-server-progress unpack 0');
}

/** The status and the download fact a failed fetch's result block holds. */
export function failureOf(lines: readonly string[]): Array<string | undefined> {
  const parsed = parseResult(lines);
  const block = 'block' in parsed ? parsed.block : 'none';
  return [
    block === 'none' ? 'none' : block.status,
    block === 'none' ? undefined : block.serverFacts.downloadStatus,
  ];
}
