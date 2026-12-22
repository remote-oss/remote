/**
 * @fileoverview The watch on a server download that stops making progress: the clock starts when a download is shown,
 * starts again at each event that moves it, and stops at the event that holds it at 100 %. Its promise settles when the
 * clock runs out, so a download that moves no bytes for a whole bound ends the wait for it.
 */

import type {Scheduler} from 'lib-helper';
import type {S045Event} from 'lib-server';

/** The watch of one download. */
export interface DownloadStall {
  /** Settles once the download made no progress for the bound. */
  readonly stalled: Promise<void>;
  /** Applies one event of the download, whichever source reported it. */
  onEvent(event: S045Event): void;
  /** Stops the clock, however the wait ended. */
  stop(): void;
}

/** A watch with no clock running: no download is known until its first `show`. */
export function downloadStall(
  scheduler: Scheduler,
  milliseconds: number,
): DownloadStall {
  let giveUp: (() => void) | undefined;
  const stalled = new Promise<void>(resolve => {
    giveUp = resolve;
  });
  let stopClock: (() => void) | undefined;
  let running = false;
  let finished = false;

  function restart(): void {
    stopClock?.();
    running = true;
    stopClock = scheduler.setTimer(milliseconds, () => {
      giveUp?.();
    });
  }

  function stop(): void {
    finished = true;
    stopClock?.();
  }

  return {
    stalled,
    onEvent: event => {
      if (finished) {
        return;
      }
      if (event.kind === 'hold') {
        stop();
      } else if (event.kind === 'show' || running) {
        restart();
      }
    },
    stop,
  };
}
