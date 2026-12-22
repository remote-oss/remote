/**
 * @fileoverview The notification that shows while the checks before a reload take long: S283, after half a second,
 * until the checks end or something else shows. It has a Cancel button, which ends the checks.
 */

import type {Logger} from 'lib-log';
import {delayedNotice} from '../engine/starting-docker.ts';
import {readTitleOf} from '../connect/progress-titles.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';

/** How long the pre-reload work runs before its progress shows, in milliseconds. */
export const PRE_RELOAD_PROGRESS_MILLISECONDS = 500;

/** What the progress needs of the editor and the clock. */
export interface PreReloadProgressPorts {
  /**
   * Shows a cancellable notification progress with `title` until `until` settles (`window.withProgress`, location
   * Notification); `cancel` is called when the user presses its Cancel button.
   */
  showProgress(title: string, until: Promise<void>, cancel: () => void): void;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer(milliseconds: number, callback: () => void): () => void;
  translate: Translate;
}

/** What the progress needs to say how long the checks took: the clock and the log. */
export interface PreReloadTiming {
  clock(): number;
  logger: Pick<Logger, 'info'>;
}

/** A started progress. */
export interface PreReloadProgress {
  /** Closes the progress, or prevents it from opening; idempotent. */
  close(): void;
}

/**
 * Starts the timer; at 500 ms, unless closed, it shows S283 until `close`. Cancel closes it and calls `onCancel`. It
 * never shows again once closed. The first close logs `the checks before the reload took <n> ms`, counted from the
 * start: the time the notice is up is that minus its 500 ms.
 */
export function startPreReloadProgress(
  ports: PreReloadProgressPorts,
  onCancel: () => void,
  timing: PreReloadTiming,
): PreReloadProgress {
  const began = timing.clock();
  let logged = false;
  const notice = delayedNotice(
    {
      setTimer: (callback, milliseconds) =>
        ports.setTimer(milliseconds, callback),
    },
    PRE_RELOAD_PROGRESS_MILLISECONDS,
    ended => {
      ports.showProgress(readTitleOf(ports.translate), ended, () => {
        progress.close();
        onCancel();
      });
    },
  );
  const progress: PreReloadProgress = {
    close: () => {
      if (!logged) {
        logged = true;
        timing.logger.info(
          `the checks before the reload took ${String(timing.clock() - began)} ms`,
        );
      }
      notice.close();
    },
  };
  return progress;
}
