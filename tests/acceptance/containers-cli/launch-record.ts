/**
 * @fileoverview What the editor's stand-in recorded of the launcher's starts, read so that an empty answer can only be
 * the record's own: a read that never happens makes every "nothing was launched" assertion pass (card #3592). It imports
 * nothing from the harness, so that the tools project can test it.
 */

/** The clock and the pause between two reads of the record. */
export interface RecordTime {
  now(): number;
  pause(): Promise<void>;
}

/** The lines of the record's text, none for no record. */
export function linesOfRecord(text: string | undefined): string[] {
  return (text ?? '').split('\n').filter(line => line !== '');
}

/**
 * The lines the record holds once it has `count` of them or `milliseconds` went by. The record is read at least once,
 * whatever `count` and `milliseconds` are, so that a `count` of none still shows what a start recorded.
 */
export async function recordedUntil(
  read: () => string | undefined,
  count: number,
  milliseconds: number,
  time: RecordTime,
): Promise<string[]> {
  const deadline = time.now() + milliseconds;
  let lines = linesOfRecord(read());
  while (lines.length < count && time.now() < deadline) {
    await time.pause();
    lines = linesOfRecord(read());
  }
  return lines;
}
