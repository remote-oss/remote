/**
 * @fileoverview The copy of the host's Git configuration into the container (card containers-181, F-1001): the rows
 * write the host's files into the home of the launch (`HOME` of the editor is the run's `git-home`), connect a dev
 * container, and read the remote user's `~/.gitconfig` from the container.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {folderOf, portsWindows} from '../containers-ports/ports-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  devContainersOf,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The run's dev container image with `git`, which the copy needs in the container: the image of the launches has none. */
async function imageWithGit(): Promise<string> {
  const imageTag = `remote-oss-c181-git:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c181-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN apk add --no-cache git openssh-client\n`,
  );
  await execFileAsync('docker', [
    'build',
    '--tag',
    imageTag,
    ...runLabelArguments(),
    context,
  ]);
  return imageTag;
}

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** Writes `text` as the host's `~/.gitconfig`. */
function writeHostConfig(text: string): void {
  mkdirSync(hostHome(), {recursive: true});
  writeFileSync(path.join(hostHome(), '.gitconfig'), text);
}

/** The text of `/root/.gitconfig` in the container of `name`, once it is there. */
async function copiedTo(name: string): Promise<string> {
  const [containerId = ''] = await devContainersOf(folderOf(name));
  let text = '';
  await waitFor(
    'the container to hold the copy of the host’s Git configuration',
    async () => {
      text = await execFileAsync('docker', [
        'exec',
        containerId,
        'sh',
        '-c',
        'cat /root/.gitconfig 2>/dev/null || true',
      ]).then(
        ({stdout}) => stdout,
        () => '',
      );
      return text !== '';
    },
    60_000,
  );
  return text;
}

describe('the copy of the host’s Git configuration into the container (card containers-181, F-1001)', function () {
  this.timeout(900_000);
  const {connectedWith} = portsWindows();
  let image = '';

  before(async () => {
    image = await imageWithGit();
  });

  // The credential helper is another criterion's file change: the rows of the copy keep it out of the file they read.
  beforeEach(() =>
    setUserSetting('dev.containers.gitCredentialHelperConfigLocation', 'none'),
  );

  afterEach(async () => {
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      undefined,
    );
  });

  it('F-1001 AC-44 (c181-core-comments): a [core] section that keeps a comment keeps its header, its comments in their order and indentation, and the other key, and only the editor line is gone', async () => {
    const copies: string[] = [];
    for (const [name, host] of [
      ['c181-comments', '[core]\n\t# before\n\teditor = vim\n\t; after\n'],
      [
        'c181-comments-key',
        '[core]\n\t# before\n\teditor = vim\n\t; after\n\tpager = less\n',
      ],
    ] as const) {
      writeHostConfig(host);
      await connectedWith(name, {image, remoteUser: 'root'});
      copies.push(await copiedTo(name));
    }
    deepStrictEqual(copies, [
      '[core]\n\t# before\n\t; after\n',
      '[core]\n\t# before\n\t; after\n\tpager = less\n',
    ]);
  });
});
