/**
 * @fileoverview The dotfiles block with an install script that runs for minutes (card #5940, F-1007 AC-31): the window is
 * connected and usable while "Configuring Dev Container (show log)" stays in the status bar, nothing stops the script,
 * the Git configuration copy starts after its end, and the progress goes. The host's `.gitconfig` is written into the
 * home of the launch (`<run>/git-home`), where the copy has something to observe.
 */

import {deepStrictEqual} from 'node:assert';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  clearSettings,
  dotfilesWindows,
  fileIn,
  imageWith,
  logMark,
  mentions,
  REPOSITORIES,
  setting,
  stampsOf,
  waitForLine,
} from '../containers/dotfiles-support.ts';
import {stateOf} from '../containers/lifecycle-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  containersLogSince,
  containersLogStampedSince,
  runShellTask,
  variable,
  waitFor,
} from '../windows/harness.ts';

/** What the terminal command of the row writes in the container, to show that the command ran there. */
const TERMINAL_FILE = '/tmp/c5940-terminal';

/** The line that shows the Git configuration copy has run. */
const COPIED = 'the Git configuration was copied';

/** How long the script sleeps when the container has no `/tmp/c1007-sleep`, in seconds. */
const LONG_SECONDS = 180;

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** The time, in epoch milliseconds, of the first line of the stamped log since `mark` that holds `text`; none when no line does. */
function firstTimeOf(mark: number, text: string): number | undefined {
  const line = containersLogStampedSince(mark).find(each =>
    each.includes(text),
  );
  const time = line === undefined ? NaN : Date.parse(line.split(' ')[0] ?? '');
  return Number.isNaN(time) ? undefined : time;
}

describe('an install script that runs for minutes (card #5940, F-1007 AC-31)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c5940-script', REPOSITORIES);
    image = await imageWith('git-script', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-31 (c5940-long-script): while an install script of 180 seconds runs the window is connected and usable and shows Configuring, nothing stops the script, the Git configuration copy starts after its end, and Configuring goes', async () => {
    writeFileSync(
      path.join(hostHome(), '.gitconfig'),
      '[user]\n\tname = c5940-long\n',
    );
    await setting('dotfiles.repository', served.urlOf('slow'));
    const mark = logMark();
    const {window, containerId} = await windows.opened('c5940-long-script', {
      image,
      name: 'Dotfiles',
    });
    await waitForLine(containerId, 'install-start', 120_000);
    const terminal = await runShellTask(
      window,
      `echo c5940 > ${TERMINAL_FILE}`,
    );
    const during = {
      terminal,
      terminalFile: (await fileIn(containerId, TERMINAL_FILE))?.trim(),
      state: await stateOf(window),
      ended: (await stampsOf(containerId, 'install-end')).length,
      copied: mentions(containersLogSince(mark), COPIED),
      gitconfig: await fileIn(containerId, '/root/.gitconfig'),
    };
    // A wait that gives up is not the red: what it waited for is read below and compared with what the criterion says.
    await waitForLine(containerId, 'install-end', 300_000).catch(
      () => undefined,
    );
    await waitFor(
      'the copy of the Git configuration',
      () => mentions(containersLogSince(mark), COPIED),
      60_000,
    ).catch(() => undefined);
    await waitFor(
      'the Configuring text to go',
      async () => !(await stateOf(window)).configuring,
      10_000,
    ).catch(() => undefined);
    const [started = 0] = await stampsOf(containerId, 'install-start');
    const [ended = 0] = await stampsOf(containerId, 'install-end');
    const copiedAt = firstTimeOf(mark, COPIED);
    deepStrictEqual(
      {
        during,
        after: {
          configuring: (await stateOf(window)).configuring,
          copied: copiedAt !== undefined,
          // The script's own stamp is whole seconds, rounded down, so the copy's time is not before it.
          copiedAfterEnd: copiedAt !== undefined && copiedAt >= ended * 1000,
          seconds: ended - started >= LONG_SECONDS,
        },
      },
      {
        during: {
          terminal: 0,
          terminalFile: 'c5940',
          state: {indicator: 'Dev Container: Dotfiles', configuring: true},
          ended: 0,
          copied: false,
          gitconfig: undefined,
        },
        after: {
          configuring: false,
          copied: true,
          copiedAfterEnd: true,
          seconds: true,
        },
      },
      `the lines of the log since the connect: ${containersLogSince(mark).join('\n')}`,
    );
  });
});
