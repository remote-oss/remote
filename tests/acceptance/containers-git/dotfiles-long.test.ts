/**
 * @fileoverview The dotfiles block with an install script that runs long (card #5713, F-1007 AC-31, AC-39): the window
 * is connected and shows "Configuring Dev Container (show log)" for as long as the script runs, nothing stops it, the
 * Git configuration copy waits for its end, and a reload while it runs neither stops it nor starts it a second time.
 * The host's `.gitconfig` is written into the home of the launch (`<run>/git-home`).
 */

import {deepStrictEqual} from 'node:assert';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  clearSettings,
  dotfilesWindows,
  fileIn,
  imageWith,
  ORDER_FILE,
  REPOSITORIES,
  runIn,
  setting,
} from '../containers/dotfiles-support.ts';
import {stateOf} from '../containers/lifecycle-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {reloaded} from '../windows/connected-windows.ts';
import {variable, waitFor} from '../windows/harness.ts';

/** The files the commands of the second row write, each line one run of the command. */
const POST_FILE = '/tmp/c5713-post';

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** Waits `seconds` seconds. */
function pause(seconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, seconds * 1000));
}

/** The lines of the order file that start with `word`, as the words that follow. */
async function linesOf(
  containerId: string,
  file: string,
  word: string,
): Promise<string[]> {
  return ((await fileIn(containerId, file)) ?? '')
    .split('\n')
    .filter(line => line.startsWith(`${word} `))
    .map(line => line.slice(word.length + 1));
}

describe('an install script that runs long (card #5713, F-1007 AC-31, AC-39)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-long', REPOSITORIES);
    image = await imageWith('git-long', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-31 (c5713-long): while an install script of 200 seconds runs the window is connected and shows Configuring, nothing stops the script, and the Git configuration copy comes after its end', async () => {
    writeFileSync(
      path.join(hostHome(), '.gitconfig'),
      '[user]\n\tname = c5713-long\n',
    );
    await setting('dotfiles.repository', served.urlOf('seconds-200'));
    const {window, containerId} = await windows.opened('c5713-long', {
      image,
      name: 'Dotfiles',
    });
    await waitFor(
      'the install script to start',
      async () =>
        (await linesOf(containerId, ORDER_FILE, 'started')).length > 0,
      120_000,
    );
    /** The window and the container as they are now. */
    async function reading() {
      return {
        state: await stateOf(window),
        gitconfig: await fileIn(containerId, '/root/.gitconfig'),
        finished: await linesOf(containerId, ORDER_FILE, 'finished'),
      };
    }
    const early = await reading();
    await pause(150);
    const late = await reading();
    await waitFor(
      'the Configuring text to go',
      async () => !(await stateOf(window)).configuring,
      180_000,
    );
    const after = await reading();
    const running = {
      state: {indicator: 'Dev Container: Dotfiles', configuring: true},
      gitconfig: undefined,
      finished: [],
    };
    deepStrictEqual(
      [
        early,
        late,
        after.state.configuring,
        after.finished.length,
        after.gitconfig?.replace(/(\thelper = ).*/u, '$1<set>'),
      ],
      [
        running,
        running,
        false,
        1,
        '[user]\n\tname = c5713-long\n[credential]\n\thelper = <set>\n',
      ],
      `the readings at the start and 150 seconds on, and after the end: ${JSON.stringify([early, late, after])}`,
    );
  });

  it('F-1007 AC-39 (c5713-reload): a reload while an install script of 90 seconds runs leaves the one script running to its end, with the post-start and post-attach commands run before it ends and Configuring gone', async () => {
    await setting('dotfiles.repository', served.urlOf('seconds-90'));
    const {window, containerId} = await windows.opened('c5713-reload', {
      image,
      name: 'Dotfiles',
      postStartCommand: `echo poststart >> ${POST_FILE}`,
      postAttachCommand: `echo postattach >> ${POST_FILE}`,
    });
    await waitFor(
      'the install script to start',
      async () =>
        (await linesOf(containerId, ORDER_FILE, 'started')).length > 0,
      120_000,
    );
    await pause(5);
    await reloaded(window);
    await waitFor(
      'the Configuring text to go after the reconnect',
      async () => !(await stateOf(window)).configuring,
      30_000,
    );
    const during = {
      finished: await linesOf(containerId, ORDER_FILE, 'finished'),
      scripts: await runIn(containerId, "ps | grep -c '[i]nstall.sh'"),
      post: await fileIn(containerId, POST_FILE),
    };
    await waitFor(
      'the install script to end',
      async () =>
        (await linesOf(containerId, ORDER_FILE, 'finished')).length > 0,
      180_000,
    );
    const starts = await linesOf(containerId, ORDER_FILE, 'started');
    deepStrictEqual(
      [
        during.finished,
        during.scripts,
        starts.length,
        (during.post ?? '')
          .split('\n')
          .filter(line => line !== '')
          .sort(),
      ],
      [[], '1', 1, ['postattach', 'poststart']],
      `the script when the Configuring text had gone, and its start stamps: ${JSON.stringify({during, starts})}`,
    );
  });
});
