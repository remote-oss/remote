/**
 * @fileoverview The reads of a virtualized list's walk (card #2960): the merge of the viewport reads, where a read
 * that starts mid-list is corrected by the wheel to the top and a walk that never reaches the top misses the rows
 * above it, and the direction a wheel went, told by its labels; the sign of the wheel that stands the list at its
 * top stands on the direction its probe told, re-read while the list's rows are still filling (card #3000).
 */

import {deepStrictEqual, notDeepStrictEqual, throws} from 'node:assert';
import {
  mergeReads,
  shownLabels,
  wheelDirection,
  wheelTopProbe,
  type ViewRowRead,
  type WheelProbeRead,
} from './view-rows.ts';

/** A row of the fake list: `label` at its own list `index`, at its `level`. */
function sampleRow(label: string, index: number, level = 2): ViewRowRead {
  return {label, description: '', level, expanded: null, icon: '', index};
}

describe('the merge of the viewport reads of a virtualized list (card #2960)', () => {
  // The fake list has six rows, two drawn at a time, and the fresh walk reads it from its top.
  const FRESH: ReadonlyArray<readonly ViewRowRead[]> = [
    [sampleRow('a', 0), sampleRow('b', 1)],
    [sampleRow('b', 1), sampleRow('c', 2)],
    [sampleRow('c', 2), sampleRow('d', 3)],
    [sampleRow('d', 3), sampleRow('e', 4)],
    [sampleRow('e', 4), sampleRow('f', 5)],
  ];

  it('a list scrolled mid-way reads the same rows as a fresh one', () => {
    // The read stands mid-list, but the expression first wheels to the top; the page feeds the merge only the
    // reads after the top, so they stand as a fresh walk: the top's read, the walk down, and the read that closes
    // it, which shows the last pair twice.
    const scrolled: ReadonlyArray<readonly ViewRowRead[]> = [
      ...FRESH,
      [sampleRow('e', 4), sampleRow('f', 5)],
    ];
    deepStrictEqual(mergeReads(scrolled), mergeReads(FRESH));
  });

  it('a row the reads show twice keeps the first read’s values at its first place', () => {
    // One read draws the row expanded with a description; the read that shows it again draws it collapsed with
    // another. The merge's one rule — the first read's values win — is what a pinned header the walk passes again
    // needs, so this row is the one a last-read-wins merge breaks.
    const reads: ReadonlyArray<readonly ViewRowRead[]> = [
      [
        sampleRow('ssh', 0),
        {
          label: 'tty',
          description: 'work',
          level: 2,
          expanded: true,
          icon: '',
          index: 1,
        },
      ],
      [
        {
          label: 'tty',
          description: 'now idle',
          level: 2,
          expanded: false,
          icon: '',
          index: 1,
        },
        sampleRow('modem', 2),
      ],
    ];
    deepStrictEqual(mergeReads(reads), [
      sampleRow('ssh', 0),
      {
        label: 'tty',
        description: 'work',
        level: 2,
        expanded: true,
        icon: '',
        index: 1,
      },
      sampleRow('modem', 2),
    ]);
  });

  it('a walk that never reaches the top misses the rows above it', () => {
    const midOnly: ReadonlyArray<readonly ViewRowRead[]> = [
      [sampleRow('c', 2), sampleRow('d', 3)],
      [sampleRow('d', 3), sampleRow('e', 4)],
      [sampleRow('e', 4), sampleRow('f', 5)],
    ];
    notDeepStrictEqual(mergeReads(midOnly), mergeReads(FRESH));
  });

  it('a label that repeats at two levels keeps both rows', () => {
    const reads: ReadonlyArray<readonly ViewRowRead[]> = [
      [sampleRow('ssh', 0, 1), sampleRow('ssh', 1, 2)],
      [sampleRow('ssh', 1, 2), sampleRow('tty', 2, 2)],
    ];
    deepStrictEqual(mergeReads(reads), [
      sampleRow('ssh', 0, 1),
      sampleRow('ssh', 1, 2),
      sampleRow('tty', 2, 2),
    ]);
  });

  it('a row without a whole-number index fails the merge, naming it', () => {
    const broken: ReadonlyArray<readonly ViewRowRead[]> = [
      [
        {
          label: 'ssh',
          description: '',
          level: 2,
          expanded: null,
          icon: '',
          index: Number.NaN,
        },
      ],
    ];
    throws(
      () => mergeReads(broken),
      /a read row without its list index: "ssh"/,
    );
  });

  it('rows that share a level and a label are rows apart, not one row', () => {
    // A host's identical folder rows (F-5104 AC-48): the level and label alone would merge them, and the list's
    // own index of each row keeps them apart.
    const reads: ReadonlyArray<readonly ViewRowRead[]> = [
      [sampleRow('ssh', 0), sampleRow('ssh', 1)],
      [sampleRow('ssh', 1), sampleRow('ssh', 2)],
    ];
    deepStrictEqual(mergeReads(reads), [
      sampleRow('ssh', 0),
      sampleRow('ssh', 1),
      sampleRow('ssh', 2),
    ]);
  });
});

describe('the direction of a wheel of a virtualized list, told by its labels (card #2960)', () => {
  it('a wheel that reveals the rows below reads down', () => {
    deepStrictEqual(
      wheelDirection(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'e']),
      'down',
    );
  });

  it('a wheel that reveals the rows above reads up', () => {
    deepStrictEqual(
      wheelDirection(['c', 'd', 'e', 'f'], ['b', 'c', 'd', 'e']),
      'up',
    );
  });

  it('labels that show no moved edge read neither', () => {
    deepStrictEqual(
      wheelDirection(['a', 'b', 'c'], ['a', 'b', 'c']),
      undefined,
    );
  });

  it('a pinned header left in the labels can hide the wheel, so the page leaves it out', () => {
    deepStrictEqual(
      wheelDirection(['ssh', 'a', 'b', 'c'], ['ssh', 'b', 'c', 'd']),
      undefined,
    );
  });
});

describe('the probe of the wheel that stands a virtualized list at its top (card #3000)', () => {
  /**
   * A probe that answers each wheel with the read it stands at, in order, echoing the wheel's delta, and
   * recording the deltas it was sent.
   */
  function scriptedProbe(reads: readonly WheelProbeRead[], sent: number[]) {
    let stands = 0;
    return (delta: number) => {
      const read = reads[stands];
      stands += 1;
      if (read === undefined) {
        throw new Error('the scripted probe ran out of reads');
      }
      sent.push(delta);
      return Promise.resolve({...read, delta});
    };
  }

  it('a list that fills after the first read tells its direction on the re-read', async () => {
    // The list fills while the first read stands: the viewport gains a row and its top does not shift, so the
    // labels tell no direction; the probe wheels the list again, and the shifted read tells it.
    const reads: readonly WheelProbeRead[] = [
      {delta: -400, moved: true, before: ['a', 'b'], after: ['a', 'b', 'c']},
      {
        delta: -400,
        moved: true,
        before: ['a', 'b', 'c'],
        after: ['b', 'c', 'd'],
      },
    ];
    const sent: number[] = [];
    deepStrictEqual(
      {verdict: await wheelTopProbe(scriptedProbe(reads, sent)), sent},
      {verdict: {settled: true, sign: 400, reads: 2}, sent: [-400, -400]},
    );
  });

  it('a list that never stops filling stands unsettled after its three reads', async () => {
    const reads: readonly WheelProbeRead[] = [
      {delta: -400, moved: true, before: ['h', 'i'], after: ['h', 'i', 'j']},
      {
        delta: -400,
        moved: true,
        before: ['h', 'i', 'j'],
        after: ['h', 'i', 'j', 'k'],
      },
      {
        delta: -400,
        moved: true,
        before: ['h', 'i', 'j', 'k'],
        after: ['h', 'i', 'j', 'k', 'l'],
      },
    ];
    const sent: number[] = [];
    deepStrictEqual(
      {verdict: await wheelTopProbe(scriptedProbe(reads, sent)), sent},
      {verdict: {settled: false, sign: 0, reads: 3}, sent: [-400, -400, -400]},
    );
  });

  it('a first probe that reads up gives the sign of the delta it wheeled at', async () => {
    const reads: readonly WheelProbeRead[] = [
      {
        delta: -400,
        moved: true,
        before: ['c', 'd', 'e', 'f'],
        after: ['b', 'c', 'd', 'e'],
      },
    ];
    const sent: number[] = [];
    deepStrictEqual(
      [await wheelTopProbe(scriptedProbe(reads, sent)), sent],
      [{settled: true, sign: -400, reads: 1}, [-400]],
    );
  });

  it('a list that moves at neither sign stands at its top, sending the two probes in order', async () => {
    const reads: readonly WheelProbeRead[] = [
      {delta: -400, moved: false, before: ['m', 'n'], after: ['m', 'n']},
      {delta: 400, moved: false, before: ['m', 'n'], after: ['m', 'n']},
    ];
    const sent: number[] = [];
    deepStrictEqual(
      [await wheelTopProbe(scriptedProbe(reads, sent)), sent],
      [{settled: true, sign: 0, reads: 1}, [-400, 400]],
    );
  });

  it('a re-read of a filling list goes out at the sign that moved, not the first probe’s', async () => {
    const reads: readonly WheelProbeRead[] = [
      {delta: -400, moved: false, before: ['u', 'v'], after: ['u', 'v']},
      {delta: 400, moved: true, before: ['u', 'v'], after: ['u', 'v', 'w']},
      {
        delta: 400,
        moved: true,
        before: ['u', 'v', 'w'],
        after: ['v', 'w', 'x'],
      },
    ];
    const sent: number[] = [];
    deepStrictEqual(
      {verdict: await wheelTopProbe(scriptedProbe(reads, sent)), sent},
      {verdict: {settled: true, sign: -400, reads: 2}, sent: [-400, 400, 400]},
    );
  });
});

describe('the labels a walk that could not reach its list’s top tells on stderr (card #3000)', () => {
  it('the labels stand at the first 20, each cut at 80 characters, and the left-out ones are named as more', () => {
    const labels = [
      'x'.repeat(81),
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
      'j',
      'k',
      'l',
      'm',
      'n',
      'o',
      'p',
      'q',
      'r',
      's',
      't',
      'u',
      'v',
    ];
    deepStrictEqual(
      shownLabels(labels),
      `${'x'.repeat(80)}…, a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s and 3 more`,
    );
  });

  it('a list of 20 labels, one of exactly 80 characters, stands whole with no tail, and the empty list tells nothing', () => {
    const labels = [
      'y'.repeat(80),
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
      'j',
      'k',
      'l',
      'm',
      'n',
      'o',
      'p',
      'q',
      'r',
      's',
    ];
    deepStrictEqual(
      [shownLabels(labels), shownLabels([])],
      [
        `${'y'.repeat(80)}, a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s`,
        '',
      ],
    );
  });
});
