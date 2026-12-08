/**
 * @fileoverview The git fixtures of the pull request clone rows: bare repositories under the download host's git folder,
 * which the stand-in for GitHub's git hosting serves to a clone of `<bridge>/git/<owner>/<repo>`.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {variable} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The dev container configuration of the repositories the rows clone: an image that starts without a build. */
export const FIXTURE_CONFIGURATION =
  '{"image": "mcr.microsoft.com/devcontainers/javascript-node:5-26-trixie"}\n';

/** The text git would show of the address a base repository is cloned from: the download host's, by its bridge address. */
export function clonedFrom(repository: string): string {
  return `${variable('HARNESS_DOWNLOADS_BRIDGE')}/git/${repository}`;
}

/** The folder of the stand-in repositories, which the download host serves under `/git/`. */
export function gitFolder(): string {
  return path.join(path.dirname(variable('HARNESS_DOWNLOADS_LOG')), 'git');
}

/** Runs git in `folder` as a fixture author. */
export async function fixtureGit(folder: string, ...gitArguments: string[]) {
  await execFileAsync('git', [
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-C',
    folder,
    ...gitArguments,
  ]);
}

/** Commits `files` (name to text) in the work folder `folder`. */
export async function commitFiles(
  folder: string,
  message: string,
  files: Record<string, string>,
) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), {recursive: true});
    writeFileSync(path.join(folder, name), text);
  }
  await fixtureGit(folder, 'add', '-A');
  await fixtureGit(folder, 'commit', '-q', '-m', message);
}

/** Makes `workFolder`, a repository with commits, the served bare repository `<owner>/<repo>` of the git folder. */
export async function serveRepository(
  workFolder: string,
  repository: string,
): Promise<void> {
  const served = gitFolder();
  mkdirSync(path.join(served, path.dirname(repository)), {recursive: true});
  await execFileAsync('git', [
    'clone',
    '-q',
    '--bare',
    workFolder,
    path.join(served, `${repository}.git`),
  ]);
}

/**
 * The four buttons of the clone failure's dialog in the order the platform lays them out: Windows puts the primary button
 * first and the cancel button third (observed on the Windows job), so `coreButtons`, which keeps the other buttons in
 * order, does not give it.
 */
export function cloneFailureButtons(
  platform: string = process.platform,
): string[] {
  return platform === 'win32'
    ? [
        'Retry',
        'Edit devcontainer.json in Recovery Container',
        'Close Remote',
        'More Actions...',
      ]
    : [
        'Close Remote',
        'Edit devcontainer.json in Recovery Container',
        'More Actions...',
        'Retry',
      ];
}

/** The command of Clone GitHub Pull Request in Container Volume. */
export const PULL_REQUEST_COMMAND = 'remote-containers.openPullRequestInVolume';

/** The message of that command's input box while the text passes the live check. */
export const PULL_REQUEST_MESSAGE_VALID =
  "Enter a GitHub pull request url (Press 'Enter' to confirm or 'Escape' to cancel)";
