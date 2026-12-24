/**
 * @fileoverview F-1007 AC-28, the display variables of the install script (card #5941): the script runs with the
 * variables of the display forwarding, DISPLAY and REMOTE_CONTAINERS_DISPLAY_SOCK, in its environment.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  clearSettings,
  dotfilesWindows,
  fileIn,
  imageWith,
  REPOSITORIES,
  setting,
} from '../containers/dotfiles-support.ts';

/** The variables of the environment text `text`, one `NAME=value` a line, by name. */
function variablesOf(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}

describe('the dotfiles install script with the display forwarding (card #5941, F-1007 AC-28)', function () {
  this.timeout(900_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-display', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-28 (c5941-display-env): the install script’s environment holds DISPLAY and REMOTE_CONTAINERS_DISPLAY_SOCK with the forwarding’s values', async () => {
    await setting('dotfiles.repository', served.urlOf('environment'));
    const {containerId} = await windows.connected('c5941-display-env', {
      image,
    });
    const recorded = variablesOf(
      (await fileIn(containerId, '/root/c1007-environment')) ?? '',
    );
    deepStrictEqual(
      [recorded.DISPLAY, recorded.REMOTE_CONTAINERS_DISPLAY_SOCK],
      [':0', '/tmp/.X11-unix/X0'],
    );
  });
});
