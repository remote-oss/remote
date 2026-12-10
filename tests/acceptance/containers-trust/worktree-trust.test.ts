/**
 * @fileoverview F-0411 AC-10 (card #4421): the window of a linked worktree whose container mounts the main repository's
 * Git directory, rebuilt with the setting on, is trusted without a question and without Restricted Mode once the user
 * trusted its folder; that trust is the user's, so "Don't Trust" in core's Workspace Trust editor takes effect and the
 * question comes back; and the container's other folders, the main repository's and `/tmp` alike, open with no
 * question while the container's folder is trusted, and ask once it is not.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {engineEnvironment} from '../../../tools/acceptance-engine.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isTrusted,
  trustSettled,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  clickButton,
  dialogOf,
  hasStatusItem,
  outputChannelOf,
  outputPanelText,
  pageText,
  statusBarContents,
  waitForDialog,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

const WORKTREE_SETTING = 'dev.containers.experimentalMountGitWorktreeCommonDir';

/** The question core asks for the folder, with the extension's text under it. */
const QUESTION = 'Do you trust the authors of the files in this folder?';

/** The branch the linked worktree has checked out, which core's Git item shows once Git works in the window. */
const BRANCH = 'c4421-branch';

/** How long a rebuild and its connect take. */
const CONNECT_MILLISECONDS = 300_000;

/**
 * What a window shows of its trust: whether it is trusted, a trust dialog, and core's Restricted Mode item, which shows
 * only once a question is answered.
 */
interface TrustReading {
  trusted: boolean | undefined;
  dialog: string | undefined;
  restricted?: boolean;
}

/** Runs git in `directory` as the rows' author. */
async function runGit(
  directory: string,
  ...parameters: string[]
): Promise<void> {
  await execFileAsync(
    'git',
    ['-c', 'user.name=Row', '-c', 'user.email=row@example.com', ...parameters],
    {cwd: directory},
  );
}

/**
 * A main repository named `main` with a configuration whose image has Git, for core's Git extension in the container,
 * and its sibling worktree `linked` on `BRANCH`.
 */
async function worktreeOf(
  main: string,
  linked: string,
): Promise<{main: string; linked: string}> {
  const mainFolder = devContainerFolder(main, {
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
    remoteUser: 'node',
  });
  writeFileSync(
    path.join(mainFolder, '.devcontainer', 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN apk add --no-cache git\n`,
  );
  const linkedFolder = path.join(variable('HARNESS_RUN_FOLDER'), linked);
  mkdirSync(path.dirname(linkedFolder), {recursive: true});
  await runGit(mainFolder, 'init', '-q');
  await runGit(mainFolder, 'add', '.');
  await runGit(mainFolder, 'commit', '-q', '-m', 'configuration');
  await runGit(
    mainFolder,
    'worktree',
    'add',
    '-q',
    '--relative-paths',
    '-b',
    BRANCH,
    linkedFolder,
  );
  return {main: mainFolder, linked: linkedFolder};
}

/**
 * What window `name` shows of its trust, once it has settled on `expected`, or after the wait; a window that asks is read
 * while its question is open.
 */
async function trustOf(name: string, expected: boolean): Promise<TrustReading> {
  const reading = {
    trusted: await trustSettled(name, expected),
    dialog: (await dialogOf(name))?.message,
  };
  return expected
    ? {
        ...reading,
        restricted: await hasStatusItem(name, 'status.workspaceTrust'),
      }
    : reading;
}

/**
 * What the window `name` shows of core's Git extension when its Git item has not shown the branch: the status bar's
 * text, whether `git.showOutput` ran (`ok`, or its error: it fails when Git is not running in the window), the name of
 * the channel the Output panel then shows (waited for up to ten seconds), and, only when that is the Git channel, the
 * lines the panel has rendered (the editor draws the visible lines of a channel, so these are not the whole channel)
 * with their count.
 */
async function gitReading(name: string): Promise<string> {
  const statusBar = await statusBarContents(name).catch(
    (failed: unknown) => `no read: ${String(failed)}`,
  );
  const shown = await inWindow(name, 'git.showOutput').then(
    () => 'ok',
    (failed: unknown) => `failed: ${String(failed)}`,
  );
  const channel = await waitFor(
    'the Output panel to show the Git channel',
    async () => (await outputChannelOf(name)) === 'Git',
    10_000,
  ).then(
    () => 'Git',
    async () => (await outputChannelOf(name).catch(() => undefined)) ?? 'none',
  );
  const lines =
    channel === 'Git'
      ? (await outputPanelText(name).catch(() => '')).split('\n')
      : [];
  return JSON.stringify({
    statusBar,
    showOutput: shown,
    channel,
    renderedLines: lines.length,
    gitOutput: lines.slice(-40),
  });
}

/** What `docker exec` with `command` prints, or the failure when it fails. */
async function inContainer(...command: string[]): Promise<string> {
  const ended = await execFileAsync('docker', ['exec', ...command], {
    env: engineEnvironment(process.env),
  }).catch((failed: unknown) => ({stdout: `refused: ${String(failed)}`}));
  return ended.stdout.trim();
}

/** The authority of the container window `name`, from its folder. */
async function authorityOf(name: string): Promise<string> {
  const [folder = ''] = (await windowState(name)).folders;
  return new URL(decodeURIComponent(folder)).host;
}

/** Opens the container folder `folder` of `authority` in a new window, and gives the window's name. */
async function openContainerFolder(
  authority: string,
  folder: string,
): Promise<string> {
  const name = path.posix.basename(folder);
  const before = activations(name);
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    `vscode-remote://${authority}${folder}`,
  );
  await waitFor(
    `a window named ${name} to activate its agent`,
    () => Promise.resolve(activations(name) > before),
    60_000,
  );
  return name;
}

/** The trust reading of `folder` of `authority`, opened in a window of its own that is then closed. */
async function openedTrust(
  authority: string,
  folder: string,
  expected: boolean,
): Promise<TrustReading> {
  const name = await openContainerFolder(authority, folder);
  try {
    if (!expected) {
      await waitForDialog(name, CONNECT_MILLISECONDS);
    }
    return await trustOf(name, expected);
  } finally {
    await closeWindow(name);
  }
}

describe('F-0411 the rebuilt worktree window and its container folders under workspace trust (card #4421)', function () {
  this.timeout(1_800_000);
  const main = 'c4421-main';
  const linked = 'c4421-wt';
  let folders: {main: string; linked: string} | undefined;
  let window = '';
  let authority = '';

  before(async () => {
    await setUserSetting(WORKTREE_SETTING, true);
    folders = await worktreeOf(main, linked);
    window = await openFolderWindow(folders.linked);
    const rebuilding = inWindow(
      window,
      'remote-containers.rebuildAndReopenInContainer',
    );
    await waitForDialog(window, 60_000);
    await answerDialog(window, 'Trust Folder & Continue');
    await rebuilding.catch(() => undefined);
    await connectedToContainer(window, CONNECT_MILLISECONDS);
    authority = await authorityOf(window);
  });

  after(async () => {
    await setUserSetting(WORKTREE_SETTING, undefined);
    if (folders !== undefined) {
      await removeContainers(folders.linked);
      await removeContainers(folders.main);
    }
  });

  it('F-0411 AC-10 (c4421-trusted): the rebuilt window is trusted with no trust dialog and no Restricted Mode, also once core’s Git extension works with the main repository and shows the branch', async () => {
    try {
      await waitFor(
        'core’s Git item to show the branch',
        async () => (await pageText(window)).includes(BRANCH),
        120_000,
      );
    } catch (caught) {
      throw new Error(
        `${caught instanceof Error ? caught.message : String(caught)}; ${await gitReading(window)}`,
        {cause: caught},
      );
    }
    // The branch is read first, with no file of the worktree opened: core's Git scans once, and the entry is made before the
    // connect reports ready. BR-13: Git as the remote user works in the worktree's folder; the system list holds that one folder where the engine
    // mounts it owned by root (a Windows host), and what the image had (nothing) where the mount is the user's own.
    const container = (await devContainersOf(folders?.linked ?? ''))[0] ?? '';
    const worktreeFolder = `/workspaces/${path.basename(folders?.linked ?? '')}`;
    const reads = {
      asRemoteUser: await inContainer(
        '-u',
        'node',
        container,
        'git',
        '-C',
        worktreeFolder,
        'rev-parse',
        '--show-toplevel',
      ),
      systemList: await inContainer(
        '-u',
        'root',
        container,
        'sh',
        '-c',
        'git config --system --get-all safe.directory; true',
      ),
    };
    deepStrictEqual(
      [await trustOf(window, true), reads],
      [
        {trusted: true, dialog: undefined, restricted: false},
        {
          asRemoteUser: worktreeFolder,
          systemList: process.platform === 'win32' ? worktreeFolder : '',
        },
      ],
    );
  });

  it('F-0411 AC-10 (c4421-folders-trusted): /workspaces/<main> and /tmp of the container open with no trust question and no Restricted Mode while its folder is trusted', async () => {
    const readings = [
      await openedTrust(authority, `/workspaces/${main}`, true),
      await openedTrust(authority, '/tmp', true),
    ];
    const trusted = {trusted: true, dialog: undefined, restricted: false};
    deepStrictEqual(readings, [trusted, trusted]);
  });

  it('F-0411 AC-10 (c4421-dont-trust): "Don’t Trust" in core’s Workspace Trust editor takes effect, the window reopens and asks the trust question again, and the container’s folders then ask too', async () => {
    await inWindow(window, 'workbench.trust.manage');
    await waitFor(
      "the Don't Trust button of the trust editor",
      async () =>
        clickButton(window, "Don't Trust").then(
          () => true,
          () => false,
        ),
      30_000,
    );
    const asked = (await waitForDialog(window, CONNECT_MILLISECONDS)).message;
    const untrusted = (await isTrusted(window)) === false;
    await answerDialog(window, 'Cancel');
    const readings = [
      await openedTrust(authority, `/workspaces/${main}`, false),
      await openedTrust(authority, '/tmp', false),
    ];
    const asking = {trusted: false, dialog: QUESTION};
    deepStrictEqual(
      {asked, untrusted, readings},
      {asked: QUESTION, untrusted: true, readings: [asking, asking]},
    );
  });
});
