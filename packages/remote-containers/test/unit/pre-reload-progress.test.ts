import {deepStrictEqual} from 'node:assert';
import {
  PRE_RELOAD_PROGRESS_MILLISECONDS,
  startPreReloadProgress,
} from '../../src/open/pre-reload-progress.ts';
import {settled} from './pending.ts';

const START =
  '[Reading Dev Container Configuration (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")';

/** The timer and the notification a row steers, and what they recorded. */
interface Recording {
  waits: number[];
  fire: Array<() => void>;
  stops: number;
  shown: string[];
  closes: number;
  /** The Cancel callbacks of the progresses shown. */
  cancels: Array<() => void>;
  /** How often the progress asked its owner to stop the work. */
  stopped: number;
  /** The log lines the progress wrote. */
  logged: string[];
  /** What the clock says at its next reading; each reading adds `step`. */
  now: number;
}

/** How far each reading of the clock moves it, in milliseconds. */
const CLOCK_STEP = 7;

function progressOf(): {
  recording: Recording;
  start: () => ReturnType<typeof startPreReloadProgress>;
} {
  const recording: Recording = {
    waits: [],
    fire: [],
    stops: 0,
    shown: [],
    closes: 0,
    cancels: [],
    stopped: 0,
    logged: [],
    now: 100,
  };
  return {
    recording,
    start: () =>
      startPreReloadProgress(
        {
          showProgress: (title, until, cancel) => {
            recording.cancels.push(cancel);
            recording.shown.push(title);
            void until.then(() => {
              recording.closes += 1;
            });
          },
          setTimer: (milliseconds, callback) => {
            recording.waits.push(milliseconds);
            recording.fire.push(callback);
            return () => {
              recording.stops += 1;
            };
          },
          translate: template => template,
        },
        () => {
          recording.stopped += 1;
        },
        {
          clock: () => {
            recording.now += CLOCK_STEP;
            return recording.now;
          },
          logger: {
            info: line => {
              recording.logged.push(line);
            },
          },
        },
      ),
  };
}

describe('the progress before a reload (card containers-24, ruling (c))', () => {
  it('ruling (c): nothing shows before 500 ms', () => {
    const {recording, start} = progressOf();
    start();
    deepStrictEqual(
      [PRE_RELOAD_PROGRESS_MILLISECONDS, recording.waits, recording.shown],
      [500, [500], []],
    );
  });

  it('ruling (c): at 500 ms S283 shows until close', async () => {
    const {recording, start} = progressOf();
    const progress = start();
    recording.fire[0]?.();
    await settled();
    const during = [recording.shown, recording.closes];
    progress.close();
    await settled();
    deepStrictEqual([during, recording.closes], [[[START], 0], 1]);
  });

  it('ruling (c): closed before 500 ms, it never shows', () => {
    const {recording, start} = progressOf();
    start().close();
    recording.fire[0]?.();
    deepStrictEqual([recording.shown, recording.stops], [[], 1]);
  });

  it('ruling (c): close is idempotent and it never reopens', async () => {
    const {recording, start} = progressOf();
    const progress = start();
    recording.fire[0]?.();
    progress.close();
    progress.close();
    recording.fire[0]?.();
    await settled();
    deepStrictEqual(
      [recording.shown, recording.closes, recording.stops],
      [[START], 1, 1],
    );
  });

  it('ruling (c): Cancel closes the progress and asks for the work to stop, once', async () => {
    const {recording, start} = progressOf();
    const progress = start();
    recording.fire[0]?.();
    await settled();
    recording.cancels[0]?.();
    await settled();
    progress.close();
    deepStrictEqual(
      [recording.closes, recording.stopped, recording.stops],
      [1, 1, 1],
    );
  });

  it('the first close logs how long the checks took, counted from the start, and only then', async () => {
    const {recording, start} = progressOf();
    const progress = start();
    recording.fire[0]?.();
    await settled();
    const before = [...recording.logged];
    progress.close();
    progress.close();
    deepStrictEqual(
      [before, recording.logged],
      [[], ['the checks before the reload took 7 ms']],
    );
  });

  it('a close before 500 ms logs too, with no notice shown', () => {
    const {recording, start} = progressOf();
    start().close();
    deepStrictEqual(
      [recording.shown, recording.logged],
      [[], ['the checks before the reload took 7 ms']],
    );
  });

  it('Cancel logs the time once, then the close that follows says nothing more', async () => {
    const {recording, start} = progressOf();
    const progress = start();
    recording.fire[0]?.();
    await settled();
    recording.cancels[0]?.();
    const afterCancel = [...recording.logged];
    progress.close();
    deepStrictEqual(
      [afterCancel, recording.logged, recording.stopped],
      [
        ['the checks before the reload took 7 ms'],
        ['the checks before the reload took 7 ms'],
        1,
      ],
    );
  });
});
