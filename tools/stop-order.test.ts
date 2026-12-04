import {deepStrictEqual, throws} from 'node:assert';
import {
  engineMillisecondsOf,
  isLifecycleAction,
  stoppedThenStartedOnce,
  timedEventsOf,
} from '../tests/acceptance/containers-shutdown/stop-order.ts';

/** The events of a stop that waited out a command ignoring the signal, then the reopen's start, from 1000 on. */
const STOP_THEN_START = [
  {action: 'kill', time: 1000},
  {action: 'kill', time: 11_000},
  {action: 'stop', time: 11_100},
  {action: 'die', time: 11_200},
  {action: 'start', time: 11_900},
];

describe('a container’s lifecycle in the engine’s clock (card #3475)', () => {
  it('#3475: the engine’s SystemTime with nanoseconds and a Z, or an offset, is read to the millisecond', () => {
    deepStrictEqual(
      [
        engineMillisecondsOf('2026-12-01T06:32:11.663385998Z\n'),
        engineMillisecondsOf('2026-12-01T07:32:11.663385998+01:00'),
        engineMillisecondsOf('2026-12-01T06:32:11Z'),
      ],
      [
        Date.UTC(2026, 11, 1, 6, 32, 11, 663),
        Date.UTC(2026, 11, 1, 6, 32, 11, 663),
        Date.UTC(2026, 11, 1, 6, 32, 11),
      ],
    );
  });

  it('#3475: an engine that gives no time is an error that quotes what it gave', () => {
    throws(
      () => engineMillisecondsOf('<no value>'),
      /the engine gave no time: "<no value>"/u,
    );
  });

  it('#3475: Docker’s TimeNano lines become events in milliseconds, and a line that is not one is skipped', () => {
    deepStrictEqual(
      timedEventsOf(
        '1796097875794123456 die\n\nwarning: something\n1796097876468000000 exec_start: sh -c true\n',
      ),
      [
        {action: 'die', time: 1796097875794},
        {action: 'exec_start: sh -c true', time: 1796097876468},
      ],
    );
  });

  it('#3475: the kill, the stop, the die and the start are the lifecycle, and other actions are not', () => {
    deepStrictEqual(
      ['kill', 'stop', 'die', 'start', 'create', 'exec_start: sh'].map(
        isLifecycleAction,
      ),
      [true, true, true, true, false, false],
    );
  });

  it('#3475: the stop’s die and then one start, from the boundary on, is a stop then a start', () => {
    deepStrictEqual(stoppedThenStartedOnce(STOP_THEN_START, 1000), true);
  });

  it('#3475: an engine a second ahead or behind the harness changes nothing, since the boundary is the engine’s own', () => {
    deepStrictEqual(
      [-1000, 1000].map(offset =>
        stoppedThenStartedOnce(
          STOP_THEN_START.map(each => ({...each, time: each.time + offset})),
          1000 + offset,
        ),
      ),
      [true, true],
    );
  });

  it('#3475: a start before the die, a second start, no die, or a lifecycle event after the start is not a stop then a start', () => {
    deepStrictEqual(
      [
        [
          {action: 'start', time: 2000},
          {action: 'die', time: 3000},
        ],
        [...STOP_THEN_START, {action: 'start', time: 12_000}],
        [
          {action: 'kill', time: 2000},
          {action: 'start', time: 3000},
        ],
        [...STOP_THEN_START, {action: 'kill', time: 12_000}],
      ].map(events => stoppedThenStartedOnce(events, 1000)),
      [false, false, false, false],
    );
  });

  it('#3475: events before the boundary do not count, at the boundary they do', () => {
    deepStrictEqual(
      [
        stoppedThenStartedOnce(
          [{action: 'start', time: 500}, ...STOP_THEN_START],
          1000,
        ),
        stoppedThenStartedOnce(
          [
            {action: 'die', time: 1000},
            {action: 'start', time: 1500},
          ],
          1000,
        ),
        stoppedThenStartedOnce(
          [
            {action: 'die', time: 999},
            {action: 'start', time: 1500},
          ],
          1000,
        ),
      ],
      [true, true, false],
    );
  });
});
