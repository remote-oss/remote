/**
 * @fileoverview title-samples: the title, indicator and notifications of a connecting SSH window, polled until both its
 * title and its indicator carry the host, so a row can read the order in which they changed.
 */

import {connectionLog, openWindow, waitFor} from './harness.ts';
import {INSTALL_MILLISECONDS} from './maintenance.ts';
import {notifications, statusBarText, windowTitle} from './renderer.ts';

/** One poll of a connecting window: when, its title and indicator, its notifications, and whether the server listened. */
export interface TitleSample {
  time: number;
  title: string;
  indicator: string;
  shown: string[];
  listening: boolean;
}

/**
 * Opens window `name` on `alias` and polls it until its title and its indicator both carry the host, giving the polls
 * and a text of the changes for an assertion's message.
 */
export async function titleSamples(
  alias: string,
  name: string,
): Promise<{samples: TitleSample[]; transitions: () => string}> {
  const mark = connectionLog().length;
  await openWindow(alias, name);
  const samples: TitleSample[] = [];
  /** The polls at which the title or the indicator changed: when, the title and the indicator. */
  function transitions(): string {
    return JSON.stringify(
      samples
        .filter(
          (sample, index) =>
            sample.title !== samples[index - 1]?.title ||
            sample.indicator !== samples[index - 1]?.indicator,
        )
        .map(sample => [
          sample.time - (samples[0]?.time ?? 0),
          sample.title,
          sample.indicator,
        ]),
    );
  }
  await waitFor(
    `${name} to show the host in its title and its indicator`,
    async () => {
      samples.push({
        time: Date.now(),
        title: await windowTitle(name).catch(() => ''),
        indicator: await statusBarText(name, 'status.host').catch(() => ''),
        shown: await notifications(name).catch(() => []),
        listening: connectionLog()
          .slice(mark)
          .some(line => line.includes('Remote server listening on port')),
      });
      const last = samples.at(-1);
      return (
        last?.indicator === `SSH: ${alias}` &&
        last.title.includes(`SSH: ${alias}`)
      );
    },
    INSTALL_MILLISECONDS,
  ).catch((caught: unknown) => {
    throw new Error(`${String(caught)}\n${transitions()}`);
  });
  return {samples, transitions};
}
