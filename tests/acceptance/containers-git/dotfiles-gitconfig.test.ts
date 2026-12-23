/**
 * @fileoverview The Git configuration an install script of the dotfiles block writes (card #5713, F-1007 AC-36): it is
 * the container's own file when the Git configuration copy (F-1001) runs after the block, which keeps it as it is, and
 * the credential helper (F-1002) adds its entry to it. The host's file is written into the home of the launch
 * (`<run>/git-home`).
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  clearSettings,
  dotfilesWindows,
  fileIn,
  imageWith,
  mentions,
  REPOSITORIES,
  setting,
} from '../containers/dotfiles-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {variable} from '../windows/harness.ts';

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

describe('the Git configuration an install script writes (card #5713, F-1007 AC-36)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-gitconfig', REPOSITORIES);
    image = await imageWith('git-gitconfig', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-36 (c5713-gitconfig): an install script that writes ~/.gitconfig keeps its content, none of the host file’s sections reach it, and only the credential helper’s entry is added', async () => {
    mkdirSync(hostHome(), {recursive: true});
    writeFileSync(
      path.join(hostHome(), '.gitconfig'),
      '[user]\n\tname = c5713-host\n\temail = c5713@example.com\n[alias]\n\thost = status\n',
    );
    await setting('dotfiles.repository', served.urlOf('writes-gitconfig'));
    const {containerId, log} = await windows.connected('c5713-gitconfig', {
      image,
    });
    const text = (await fileIn(containerId, '/root/.gitconfig')) ?? '';
    deepStrictEqual(
      {
        script: text.startsWith('[user]\n\tname = c1007-script\n'),
        hostName: text.includes('c5713-host'),
        hostSections: text.includes('[alias]'),
        helper: text.includes('[credential]\n\thelper = '),
        kept: mentions(log, "the container's Git configuration was kept"),
        copied: mentions(log, 'the Git configuration was copied'),
      },
      {
        script: true,
        hostName: false,
        hostSections: false,
        helper: true,
        kept: true,
        copied: false,
      },
      text,
    );
  });
});
