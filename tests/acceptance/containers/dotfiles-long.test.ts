/**
 * @fileoverview The dotfiles block with an install script that runs long (card #5940, F-1007 AC-39): a reload a few
 * seconds into a script of 90 seconds leaves the one script running to its end, with the post-start and post-attach
 * commands run before it ends, and "Configuring Dev Container (show log)" gone within seconds of the reconnect.
 */

import {deepStrictEqual} from 'node:assert';
import {
  clearSettings,
  dotfilesWindows,
  endedSince,
  fileIn,
  imageWith,
  logMark,
  ORDER_FILE,
  REPOSITORIES,
  runIn,
  setting,
  SLEEP_FILE,
} from './dotfiles-support.ts';
import {stateOf} from './lifecycle-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {reloaded} from '../windows/connected-windows.ts';
import {waitFor} from '../windows/harness.ts';

/** The files the commands of the second row write, each line one run of the command. */
const POST_FILE = '/tmp/c5940-post';

/** Waits `seconds` seconds. */
function pause(seconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, seconds * 1000));
}

/** The numbers after `word` on the lines of the order file that start with it, in order. */
async function stampsOf(containerId: string, word: string): Promise<number[]> {
  return ((await fileIn(containerId, ORDER_FILE)) ?? '')
    .split('\n')
    .filter(line => line.startsWith(`${word} `))
    .map(line => Number(line.slice(word.length + 1)));
}

/** Waits until the order file of `containerId` holds a line that starts with `word`. */
async function waitForLine(
  containerId: string,
  word: string,
  milliseconds: number,
): Promise<void> {
  await waitFor(
    `the order file to hold ${word}`,
    async () => (await stampsOf(containerId, word)).length > 0,
    milliseconds,
  );
}

describe('an install script that runs long (card #5940, F-1007 AC-39)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let shortened = '';

  before(async () => {
    served = await startServedRepositories('c5940-long', REPOSITORIES);
    shortened = await imageWith('git-ninety', [
      'RUN apk add --no-cache git',
      `RUN echo 90 > ${SLEEP_FILE}`,
    ]);
  });

  afterEach(async () => {
    await clearSettings();
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-39 (c5940-reload-while-installing): a reload while an install script of 90 seconds runs leaves the one script running to its end, with the post-start and post-attach commands run before it ends, and Configuring gone within seconds of the reconnect', async () => {
    await setting('dotfiles.repository', served.urlOf('slow'));
    const {window, containerId} = await windows.opened(
      'c5940-reload-while-installing',
      {
        image: shortened,
        name: 'Dotfiles',
        postStartCommand: `echo poststart >> ${POST_FILE}`,
        postAttachCommand: `echo postattach >> ${POST_FILE}`,
      },
    );
    await waitForLine(containerId, 'install-start', 120_000);
    await pause(5);
    const before = await runIn(
      containerId,
      "ps -o args | grep -c '[i]nstall.sh'",
    );
    const reloadMark = logMark();
    await reloaded(window);
    await endedSince(reloadMark);
    // A wait that gives up is not the red: what it waited for is read below and compared with what the criterion says.
    await waitFor(
      'the Configuring text to go after the reconnect',
      async () => !(await stateOf(window)).configuring,
      10_000,
    ).catch(() => undefined);
    const during = {
      before,
      configuring: (await stateOf(window)).configuring,
      after: await runIn(containerId, "ps -o args | grep -c '[i]nstall.sh'"),
      ended: (await stampsOf(containerId, 'install-end')).length,
      post: ((await fileIn(containerId, POST_FILE)) ?? '')
        .split('\n')
        .filter(line => line !== '')
        .sort(),
    };
    // A script that never ends is not the red either: its lines are read below and compared.
    await waitForLine(containerId, 'install-end', 180_000).catch(
      () => undefined,
    );
    deepStrictEqual(
      {
        during,
        starts: (await stampsOf(containerId, 'install-start')).length,
        ends: (await stampsOf(containerId, 'install-end')).length,
      },
      {
        during: {
          before: '1',
          configuring: false,
          after: '1',
          ended: 0,
          post: ['postattach', 'poststart'],
        },
        starts: 1,
        ends: 1,
      },
    );
  });
});
