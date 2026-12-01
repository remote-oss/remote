import {deepStrictEqual} from 'node:assert';
import {
  lineTimeOf,
  resolveMillisecondsOf,
  resolveStartDelayOf,
} from '../tests/acceptance/windows/containers-log-times.ts';
import {
  RELOAD_RESOLVE_STARTS_WITHIN_MILLISECONDS,
  reloadConnectedMilliseconds,
  reloadResolveMilliseconds,
} from '../tests/acceptance/windows/reload-bounds.ts';

const CLICK = Date.parse('2026-12-01T15:11:58.000Z');

/** The lines of the reload of round 2 of the macOS reads: the new window's start, its resolve and the server's. */
const RELOAD = [
  '2026-12-01T15:11:58.184Z [info] Dev Containers 0.1.0 in VSCodium - Insiders 1.140.0 (bed945dd).',
  '2026-12-01T15:11:58.980Z [info] Resolving Remote',
  '2026-12-01T15:11:59.106Z [info] findingContainer',
  '2026-12-01T15:12:06.773Z [info] Resolving Remote: 7794 ms',
  '2026-12-01T15:12:10.982Z [info] the lifecycle commands finished',
];

describe('the reload after the give-up (card #3517, F-0502 AC-5)', () => {
  it('#3517: a stamped line has its time, and a line without a stamp or with a bad one has none', () => {
    deepStrictEqual(
      [
        lineTimeOf('2026-12-01T15:11:58.980Z [info] Resolving Remote'),
        lineTimeOf('Resolving Remote'),
        lineTimeOf('2026-13-45T99:99:99.999Z [info] x'),
        lineTimeOf(' 2026-12-01T15:11:58.980Z [info] x'),
      ],
      [CLICK + 980, undefined, undefined, undefined],
    );
  });

  it('#3517: the resolve begins as long after the click as the first Resolving Remote line says, and a line before the click does not count', () => {
    deepStrictEqual(
      [
        resolveStartDelayOf(RELOAD, CLICK),
        resolveStartDelayOf(RELOAD, CLICK + 1000),
        resolveStartDelayOf(RELOAD.slice(2), CLICK),
        resolveStartDelayOf(
          ['2026-12-01T15:11:58.980Z [info] Resolving Remote: 7794 ms'],
          CLICK,
        ),
        resolveStartDelayOf(
          ['2026-12-01T15:11:58.980Z [info] x Resolving Remote'],
          CLICK,
        ),
      ],
      [980, undefined, undefined, undefined, undefined],
    );
  });

  it('#3517: the length of the resolve is the first Resolving Remote: <n> ms line, and none when there is none', () => {
    deepStrictEqual(
      [
        resolveMillisecondsOf(RELOAD),
        resolveMillisecondsOf([
          '2026-12-01T15:12:06.773Z [info] Resolving Remote: 7794 ms',
          '2026-12-01T15:12:16.000Z [info] Resolving Remote: 9000 ms',
        ]),
        resolveMillisecondsOf(RELOAD.slice(0, 3)),
        resolveMillisecondsOf([
          '2026-12-01T15:12:06.773Z [info] Resolving Remote: 7794 ms later',
        ]),
      ],
      [7794, 7794, undefined, undefined],
    );
  });

  it('#3517: the resolve must begin within 10 s of the click, on every platform', () => {
    deepStrictEqual(RELOAD_RESOLVE_STARTS_WITHIN_MILLISECONDS, 10_000);
  });

  it('#3517: only macOS has a bound on the resolve, and its connected wait is a liveness ceiling above it where the others keep eight seconds', () => {
    deepStrictEqual(
      [
        ['linux', 'darwin', 'win32'].map(platform =>
          reloadResolveMilliseconds(platform),
        ),
        ['linux', 'darwin', 'win32'].map(platform =>
          reloadConnectedMilliseconds(platform),
        ),
      ],
      [
        [undefined, 27_000, undefined],
        [8000, 120_000, 8000],
      ],
    );
  });
});
