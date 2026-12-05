import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  openEmptyWindows,
  startInWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {
  ALPINE_OPTION,
  takeFeatureScreen,
  takeOptionScreen,
} from '../windows/authoring-support.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  inputBoxOf,
  pressEnter,
  pressEscape,
  statusBarItemIds,
  statusBarText,
  typeInQuickPick,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  clonedVolumes,
  containersWith,
  dockerLines,
  removeClone,
} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The base repository of the rows: public, with a dev container configuration, and its folder. */
const BASE = 'https://github.com/microsoft/vscode-remote-try-node';
const BASE_FOLDER = 'vscode-remote-try-node';

/** A public repository with no dev container configuration, and its folder. */
const BARE = 'https://github.com/octocat/Hello-World';
const BARE_FOLDER = 'Hello-World';

/** The text of the clone warning, which shows once in the profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The buttons of the clone-failure dialog. */
const FAILURE_BUTTONS = [
  'Close Remote',
  'Edit devcontainer.json in Recovery Container',
  'More Actions...',
  'Retry',
];

/** The image that holds git, which the clone itself runs in. */
const GIT_IMAGE = 'vsc-volume-bootstrap:latest';

/** Runs the command with `typed` typed into its input box, giving the warning its Got It when it shows. */
async function startPullRequest(typed: string): Promise<void> {
  const local = await openMemoryWindow();
  await startInWindow(local, 'remote-containers.openPullRequestInVolume');
  await waitFor(
    'the clone warning or the input box',
    async () =>
      (await dialogOf(local))?.message === CLONE_WARNING ||
      (await inputBoxOf(local)) !== undefined,
    60_000,
  );
  if ((await dialogOf(local))?.message === CLONE_WARNING) {
    await answerDialog(local, 'Got It');
  }
  await waitFor(
    'the input box',
    async () => (await inputBoxOf(local)) !== undefined,
    60_000,
  );
  await typeInQuickPick(local, typed);
  await pressEnter(local);
}

/** The name of the volume of the clone typed as `typed`, once it exists. */
async function volumeOf(typed: string): Promise<string> {
  await waitFor(
    'the volume of the clone',
    async () => (await clonedVolumes(typed)).length > 0,
    60_000,
  );
  return String((await clonedVolumes(typed))[0]?.split(' ')[0]);
}

/** What git prints for `gitArguments` in the clone `folder` of `volume`, which no other container is using. */
async function gitOf(
  volume: string,
  folder: string,
  ...gitArguments: string[]
): Promise<string> {
  try {
    const {stdout} = await execFileAsync('docker', [
      'run',
      '--rm',
      '--volume',
      `${volume}:/w`,
      '--entrypoint',
      'git',
      GIT_IMAGE,
      '-c',
      'safe.directory=*',
      '-C',
      `/w/${folder}`,
      ...gitArguments,
    ]);
    return stdout.trim();
  } catch (caught) {
    // `git config --get-regexp` exits 1 with no output when nothing matches, which is no key.
    const {stderr} = caught as {stderr?: string};
    return stderr === undefined || stderr.trim() === ''
      ? ''
      : `failed ${stderr.trim()}`;
  }
}

/** What the clone of `volume` has of its pull request: branch, remotes, tracking and the two kinds of key. */
async function cloneFactsOf(volume: string, folder: string) {
  return {
    branch: await gitOf(volume, folder, 'branch', '--show-current'),
    remotes: (await gitOf(volume, folder, 'remote')).split('\n'),
    upstream: await gitOf(
      volume,
      folder,
      'rev-parse',
      '--abbrev-ref',
      '@{upstream}',
    ),
    ownerNumbers: await gitOf(
      volume,
      folder,
      'config',
      '--get-regexp',
      '^branch\\..*\\.github-pr-owner-number$',
    ),
    remoteMarks: await gitOf(
      volume,
      folder,
      'config',
      '--get-regexp',
      '^remote\\..*\\.github-pr-remote$',
    ),
  };
}

/** The labels of the dev container of `volume`'s clone, by the container the volume's label names. */
async function containerLabelsOf(
  volume: string,
): Promise<Record<string, string>> {
  const [container] = await containersWith(
    `vsch.local.repository.volume=${volume}`,
  );
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{json .Config.Labels}}',
    String(container),
  ]);
  return JSON.parse(stdout) as Record<string, string>;
}

/** The extensions the `devcontainer.metadata` label lists, across its entries. */
function metadataExtensionsOf(labels: Record<string, string>): string[] {
  const metadata = JSON.parse(
    labels['devcontainer.metadata'] ?? '[]',
  ) as Array<{
    customizations?: {vscode?: {extensions?: string[]}};
  }>;
  return metadata.flatMap(
    entry => entry.customizations?.vscode?.extensions ?? [],
  );
}

/** The bootstrap containers, in any state, by the image they run. */
function bootstrapContainers(): Promise<string[]> {
  return dockerLines('ps', '-a', '-q', '--filter', `ancestor=${GIT_IMAGE}`);
}

/** The text of the source control items of the status bar of window `name`, once one shows `branch`. */
async function sourceControlBar(
  name: string,
  branch: string,
): Promise<string[]> {
  let texts: string[] = [];
  await waitFor(
    `the source control status bar of ${name} to show ${branch}`,
    async () => {
      const ids = (await statusBarItemIds(name)).filter(id =>
        id.includes('scm'),
      );
      texts = await Promise.all(ids.map(id => statusBarText(name, id)));
      return texts.some(text => text.includes(branch));
    },
    120_000,
  );
  return texts;
}

/** Waits for a new empty local window after `known` and returns its name. */
async function newEmptyWindow(known: readonly string[]): Promise<string> {
  let found = '';
  await waitFor(
    'an empty local window',
    () => {
      found = openEmptyWindows().find(each => !known.includes(each)) ?? '';
      return found !== '';
    },
    60_000,
  );
  return found;
}

describe('the head branch of a pull request clone (card containers-153, F-0703 part B)', function () {
  this.timeout(1_800_000);

  it('F-0703 AC-8, AC-12, AC-13 (c153-fork): by BR-4, BR-6 and BR-7 a fork gets its remote, its branch checked out tracking it and both keys, the source control status bar shows that branch, and the dev container lists the Pull Requests extension and no pull request label', async () => {
    const typed = `${BARE}/pull/3`;
    await removeClone(typed);
    await startPullRequest(typed);
    await connectedToContainer(BARE_FOLDER, 900_000);
    const bar = await sourceControlBar(BARE_FOLDER, 'main');
    const volume = await volumeOf(typed);
    const labels = await containerLabelsOf(volume);
    const facts = await cloneFactsOf(volume, BARE_FOLDER);
    await closeWindow(BARE_FOLDER);
    deepStrictEqual(
      {
        branchShown: bar.some(text => text.includes('main')),
        facts,
        extensions: metadataExtensionsOf(labels).filter(
          extension => extension === 'GitHub.vscode-pull-request-github',
        ),
        pullRequestLabel: Object.keys(labels).filter(label =>
          label.includes('pullRequestId'),
        ),
        repositoryLabel: labels['vsch.local.repository'],
      },
      {
        branchShown: true,
        facts: {
          branch: 'main',
          remotes: ['microsoft', 'origin'],
          upstream: 'microsoft/main',
          ownerNumbers:
            'branch.main.github-pr-owner-number octocat#Hello-World#3',
          remoteMarks: 'remote.microsoft.github-pr-remote true',
        },
        extensions: ['GitHub.vscode-pull-request-github'],
        pullRequestLabel: [],
        repositoryLabel: typed,
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-10 (c153-missing): by 6.2 and BR-6 a head repository that no longer exists shows no dialog, stays on the default branch with only origin, and still forces the extension', async () => {
    const typed = `${BASE}/pull/5`;
    await removeClone(typed);
    await startPullRequest(typed);
    await connectedToContainer(BASE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    const facts = await cloneFactsOf(volume, BASE_FOLDER);
    const labels = await containerLabelsOf(volume);
    const volumes = await clonedVolumes(typed);
    await closeWindow(BASE_FOLDER);
    deepStrictEqual(
      {
        facts,
        extension: metadataExtensionsOf(labels).includes(
          'GitHub.vscode-pull-request-github',
        ),
        volumes: volumes.map(line =>
          line.replace(/-[0-9a-f]{64} /, '-<digest> '),
        ),
      },
      {
        facts: {
          branch: 'main',
          remotes: ['origin'],
          upstream: 'origin/main',
          ownerNumbers: '',
          remoteMarks: '',
        },
        extension: true,
        volumes: [`${BASE_FOLDER}-pull-5-<digest> true`],
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-9, AC-11 (c153-same-no-config): by BR-5 and 6.1 the base repository’s own branch is checked out tracking origin with one key, and a repository with no configuration opens the picker, Escape shows S414 and Cancel keeps the volume on that branch', async () => {
    const typed = `${BARE}/pull/2`;
    await removeClone(typed);
    const known = openEmptyWindows();
    await startPullRequest(typed);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    await pressEscape(BARE_FOLDER);
    const dialog = await waitForDialog(BARE_FOLDER);
    await answerDialog(BARE_FOLDER, 'Cancel');
    const left = await newEmptyWindow(known);
    const volume = await volumeOf(typed);
    const facts = await cloneFactsOf(volume, BARE_FOLDER);
    deepStrictEqual(
      {
        facts,
        mustSelect: `${dialog.message} ${dialog.details}`.includes(
          'You must select a container configuration since the repository does not contain a dev container configuration.',
        ),
        buttons: dialog.buttons,
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        facts: {
          branch: 'test',
          remotes: ['origin'],
          upstream: 'origin/test',
          ownerNumbers:
            'branch.test.github-pr-owner-number octocat#Hello-World#2',
          remoteMarks: '',
        },
        mustSelect: true,
        buttons: ['Cancel', 'Select Configuration'],
        bootstraps: 0,
        remoteName: null,
      },
    );
    await closeWindow(left);
    await removeClone(typed);
  });

  it('F-0703 AC-26 (c153-deleted-fork-branch): by 7.E5 a fork whose branch is gone fails with S193 and its four buttons, and the volume keeps the base repository’s default branch with the fork’s remote added', async () => {
    const typed = `${BASE}/pull/6`;
    await removeClone(typed);
    const known = openEmptyWindows();
    await startPullRequest(typed);
    const dialog = await waitForDialog(BASE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    await answerDialog(BASE_FOLDER, 'Close Remote');
    const left = await newEmptyWindow(known);
    const facts = await cloneFactsOf(volume, BASE_FOLDER);
    deepStrictEqual(
      {
        shown: `${dialog.message} ${dialog.details}`.includes(
          `Failed to checkout the repository ${BASE}`,
        ),
        buttons: dialog.buttons,
        facts,
        bootstraps: (await bootstrapContainers()).length,
        containers: (
          await containersWith(`vsch.local.repository.volume=${volume}`)
        ).length,
      },
      {
        shown: true,
        buttons: FAILURE_BUTTONS,
        facts: {
          branch: 'main',
          remotes: ['octocat', 'origin'],
          upstream: 'origin/main',
          ownerNumbers: '',
          remoteMarks: '',
        },
        bootstraps: 0,
        containers: 0,
      },
    );
    await closeWindow(left);
    await removeClone(typed);
  });

  it('F-0703 AC-26 (c153-deleted-same-branch): by 7.E5 a same-repository branch that is gone fails with S193, and the volume keeps the default branch with only origin', async () => {
    const typed = `${BASE}/pull/7`;
    await removeClone(typed);
    const known = openEmptyWindows();
    await startPullRequest(typed);
    const dialog = await waitForDialog(BASE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    await answerDialog(BASE_FOLDER, 'Close Remote');
    const left = await newEmptyWindow(known);
    const facts = await cloneFactsOf(volume, BASE_FOLDER);
    deepStrictEqual(
      {buttons: dialog.buttons, facts},
      {
        buttons: FAILURE_BUTTONS,
        facts: {
          branch: 'main',
          remotes: ['origin'],
          upstream: 'origin/main',
          ownerNumbers: '',
          remoteMarks: '',
        },
      },
    );
    await closeWindow(left);
    await removeClone(typed);
  });
  it('F-0703 AC-9, AC-11 (c153-same-template): by BR-5 and 6.1 a template chosen for a repository with no configuration connects on the pull request’s own branch, which the status bar shows with the new files uncommitted', async () => {
    const typed = `${BARE}/pull/2`;
    await removeClone(typed);
    await startPullRequest(typed);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    await chooseQuickPickRow(BARE_FOLDER, 'Alpine');
    await takeOptionScreen(BARE_FOLDER, ALPINE_OPTION);
    await takeFeatureScreen(BARE_FOLDER);
    await connectedToContainer(BARE_FOLDER, 900_000);
    const bar = await sourceControlBar(BARE_FOLDER, 'test');
    const volume = await volumeOf(typed);
    const facts = await cloneFactsOf(volume, BARE_FOLDER);
    const status = await gitOf(volume, BARE_FOLDER, 'status', '--short');
    await closeWindow(BARE_FOLDER);
    deepStrictEqual(
      {
        branchShown: bar.some(text => text.includes('test*')),
        branch: facts.branch,
        remotes: facts.remotes,
        uncommitted: status.includes('.devcontainer'),
      },
      {
        branchShown: true,
        branch: 'test',
        remotes: ['origin'],
        uncommitted: true,
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-26 (c153-retry): by 7.E5 Retry after a deleted head branch connects to a dev container on the base repository’s default branch, with no dialog and no pull request key', async () => {
    const typed = `${BASE}/pull/7`;
    await removeClone(typed);
    await startPullRequest(typed);
    await waitForDialog(BASE_FOLDER, 900_000);
    await answerDialog(BASE_FOLDER, 'Retry');
    await connectedToContainer(BASE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    const facts = await cloneFactsOf(volume, BASE_FOLDER);
    const left = await dialogOf(BASE_FOLDER);
    await closeWindow(BASE_FOLDER);
    deepStrictEqual(
      {facts, dialog: left},
      {
        facts: {
          branch: 'main',
          remotes: ['origin'],
          upstream: 'origin/main',
          ownerNumbers: '',
          remoteMarks: '',
        },
        dialog: undefined,
      },
    );
    await removeClone(typed);
  });
});
