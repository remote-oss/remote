import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  openEmptyWindows,
  startInWindow,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {coreButtons} from '../windows/platform-forms.ts';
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
  statusBarText,
  typeInQuickPick,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {
  clonedVolumes,
  containersWith,
  dockerLines,
  lifecycleOf,
  removeClone,
} from './volume-clones.ts';
import {sampledWindow} from '../windows/sampled-window.ts';
import {
  clonedFrom,
  commitFiles,
  FIXTURE_CONFIGURATION,
  fixtureGit,
  gitFolder,
  serveRepository,
} from './clone-fixtures.ts';

const execFileAsync = promisify(execFile);

/**
 * The base repository of the rows, with a dev container configuration, and its folder. The rows type github.com
 * addresses; the lookup answers from the download host's stand-in API, and git clones from its stand-in repositories.
 */
const BASE = 'https://github.com/acme/base';
const BASE_FOLDER = 'base';

/** A repository with no dev container configuration, and its folder. */
const BARE = 'https://github.com/acme/bare';
const BARE_FOLDER = 'bare';

/**
 * A repository with a dev container configuration whose folder no other row opens, so that the window's title before its
 * connect is the bare folder name: the editor keeps the remote name of a folder it has connected to.
 */
const OPENING = 'https://github.com/acme/opening';
const OPENING_FOLDER = 'opening';

/**
 * Builds the bare repositories the download host serves: `acme/base` (main, with a configuration, and the branch
 * `extra`), `forker/base` (its fork, which adds the branch `topic` to main) and `acme/bare` (main with no configuration, and the branch `feature`) and `acme/opening` (main, with a configuration).
 */
async function buildRepositories(): Promise<void> {
  const work = mkdtempSync(path.join(tmpdir(), 'pull-request-fixtures-'));
  const served = gitFolder();
  rmSync(served, {recursive: true, force: true});
  const base = path.join(work, 'base');
  await execFileAsync('git', ['init', '-q', '-b', 'main', base]);
  await commitFiles(base, 'base', {
    'README.md': 'base\n',
    '.devcontainer/devcontainer.json': FIXTURE_CONFIGURATION,
  });
  await fixtureGit(base, 'checkout', '-q', '-b', 'extra');
  await commitFiles(base, 'extra', {'extra.txt': 'extra\n'});
  await fixtureGit(base, 'checkout', '-q', 'main');
  await serveRepository(base, 'acme/base');
  await fixtureGit(base, 'checkout', '-q', '-b', 'topic');
  await commitFiles(base, 'topic', {'topic.txt': 'topic\n'});
  await serveRepository(base, 'forker/base');
  const bare = path.join(work, 'bare');
  await execFileAsync('git', ['init', '-q', '-b', 'main', bare]);
  await commitFiles(bare, 'bare', {'README.md': 'bare\n'});
  await fixtureGit(bare, 'checkout', '-q', '-b', 'feature');
  await commitFiles(bare, 'feature', {'feature.txt': 'feature\n'});
  await fixtureGit(bare, 'checkout', '-q', 'main');
  await serveRepository(bare, 'acme/bare');
  const opening = path.join(work, 'opening');
  await execFileAsync('git', ['init', '-q', '-b', 'main', opening]);
  await commitFiles(opening, 'opening', {
    'README.md': 'opening\n',
    '.devcontainer/devcontainer.json': FIXTURE_CONFIGURATION,
  });
  await serveRepository(opening, 'acme/opening');
  rmSync(work, {recursive: true, force: true});
}

/** The text of the clone warning, which shows once in the profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The image that holds git, which the clone itself runs in. */
const GIT_IMAGE = 'vsc-volume-bootstrap:latest';

/** Runs the command with `typed` typed into its input box, giving the warning its Got It when it shows. */
async function startPullRequest(typed: string, window?: string): Promise<void> {
  const local = window ?? (await openMemoryWindow());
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

/** The labels of the volume `volume`. */
async function volumeLabelsOf(volume: string): Promise<Record<string, string>> {
  const {stdout} = await execFileAsync('docker', [
    'volume',
    'inspect',
    '--format',
    '{{json .Labels}}',
    volume,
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

  before(buildRepositories);

  it('F-0703 AC-8, AC-12, AC-13 (c153-fork): by BR-4, BR-6 and BR-7 a fork gets its remote, its branch checked out tracking it and both keys, and the dev container lists the Pull Requests extension and no pull request label', async () => {
    const typed = `${BASE}/pull/1`;
    await removeClone(typed);
    await startPullRequest(typed);
    await connectedToContainer(BASE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    const labels = await containerLabelsOf(volume);
    const facts = await cloneFactsOf(volume, BASE_FOLDER);
    await closeWindow(BASE_FOLDER);
    deepStrictEqual(
      {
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
        facts: {
          branch: 'topic',
          remotes: ['forker', 'origin'],
          upstream: 'forker/topic',
          ownerNumbers: 'branch.topic.github-pr-owner-number acme#base#1',
          remoteMarks: 'remote.forker.github-pr-remote true',
        },
        extensions: ['GitHub.vscode-pull-request-github'],
        pullRequestLabel: [],
        repositoryLabel: typed,
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-8, AC-9 (c4258-segment): by BR-5 the owner-number key ends with the segment as typed, 1abc, for the pull request of its leading digits', async () => {
    const typed = `${BASE}/pull/1abc`;
    await removeClone(typed);
    await startPullRequest(typed);
    await connectedToContainer(BASE_FOLDER, 900_000);
    const facts = await cloneFactsOf(await volumeOf(typed), BASE_FOLDER);
    await closeWindow(BASE_FOLDER);
    deepStrictEqual(
      facts.ownerNumbers,
      'branch.topic.github-pr-owner-number acme#base#1abc',
    );
    await removeClone(typed);
  });

  it('F-0703 AC-10 (c153-missing): by 6.2 and BR-6 a head repository that no longer exists shows no dialog, stays on the default branch with only origin, and still forces the extension', async () => {
    const typed = `${BASE}/pull/2`;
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
        volumes: [`${BASE_FOLDER}-pull-2-<digest> true`],
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-7, AC-25 (c153-volumes): each typed text of a pull request clones into a volume of its own, named and labelled from the text as typed, holding the base repository’s whole clone with every branch, also when the head repository is gone', async () => {
    const texts = [
      `${BASE}/pull/1`,
      'github.com/acme/base/pull/1',
      `${BASE}/pull/1/files`,
      `${BASE}/pull/2`,
    ];
    const clones = [];
    let standing: string[] = [];
    try {
      for (const typed of texts) {
        if (typed === texts[3]) {
          standing = (
            await dockerLines(
              'volume',
              'ls',
              '--filter',
              'label=vsch.local.repository.pullRequestId=1',
              '--format',
              '{{.Label "vsch.local.repository"}} {{.Name}}',
            )
          )
            .filter(line => line.includes('/acme/base/'))
            .map(line => line.replace(/-[0-9a-f]{64}$/, '-<digest>'))
            .sort();
        }
        await removeClone(typed);
        await startPullRequest(typed);
        await connectedToContainer(BASE_FOLDER, 900_000);
        const volume = await volumeOf(typed);
        await closeWindow(BASE_FOLDER);
        const labels = await volumeLabelsOf(volume);
        clones.push({
          volume,
          typed,
          read: {
            name: volume.replace(/-[0-9a-f]{64}$/, '-<digest>'),
            repository: labels['vsch.local.repository'],
            pullRequestId: labels['vsch.local.repository.pullRequestId'],
            unique: labels['vsch.local.repository.unique'],
            branches: (
              await gitOf(
                volume,
                BASE_FOLDER,
                'branch',
                '-r',
                '--format=%(refname:short)',
              )
            )
              .split('\n')
              .filter(
                branch =>
                  branch.startsWith('origin/') && branch !== 'origin/HEAD',
              )
              .sort(),
            shallow: await gitOf(
              volume,
              BASE_FOLDER,
              'rev-parse',
              '--is-shallow-repository',
            ),
          },
        });
      }
      deepStrictEqual(
        {
          reads: clones.map(clone => clone.read),
          standing,
          digests: new Set(
            clones.slice(0, 3).map(clone => clone.volume.slice(-64)),
          ).size,
        },
        {
          reads: [
            [texts[0], '1', 'base-pull-1-<digest>'],
            [texts[1], '1', 'base-pull-1-<digest>'],
            [texts[2], '1', 'base-pull-1-<digest>'],
            [texts[3], '2', 'base-pull-2-<digest>'],
          ].map(([typed, pullRequest, name]) => ({
            name,
            repository: typed,
            pullRequestId: pullRequest,
            unique: 'true',
            branches: ['origin/extra', 'origin/main'],
            shallow: 'false',
          })),
          standing: texts
            .slice(0, 3)
            .map(typed => `${typed} base-pull-1-<digest>`)
            .sort(),
          digests: 3,
        },
      );
    } finally {
      for (const typed of texts) {
        await removeClone(typed);
      }
    }
  });

  it('F-0703 AC-18 (c153-progress): Enter on a pull request the lookup resolves makes the window title the base repository’s bare folder name and shows the indicator Opening Remote..., then the message Connecting to Dev Container (show log) alone with an indeterminate bar, then the same message with the suffix: Cloning Repository and a determinate bar', async () => {
    const typed = `${OPENING}/pull/1`;
    await removeClone(typed);
    const stop = sampledWindow(OPENING_FOLDER);
    await startPullRequest(typed);
    await connectedToContainer(OPENING_FOLDER, 900_000);
    const seen = await stop();
    await closeWindow(OPENING_FOLDER);
    const message = 'Connecting to Dev Container (show log)';
    deepStrictEqual(
      {
        title: seen.titles.includes(`[${OPENING_FOLDER}]`),
        indicator: seen.hosts.includes('Opening Remote...'),
        bars: seen.bars,
      },
      {
        title: true,
        indicator: true,
        bars: [
          `${message} | infinite`,
          `${message}: Cloning Repository | discrete`,
        ],
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-24 (c153-reuse): the same text from a local window reconnects to the clone’s volume and container with an earlier branch switch and untracked file still there, and from the connected window nothing happens', async () => {
    const typed = `${BASE}/pull/1`;
    await removeClone(typed);
    try {
      await startPullRequest(typed);
      await connectedToContainer(BASE_FOLDER, 900_000);
      const volume = await volumeOf(typed);
      const [container] = await containersWith(
        `vsch.local.repository.volume=${volume}`,
      );
      async function inContainer(...command: string[]): Promise<string> {
        const {stdout} = await execFileAsync('docker', [
          'exec',
          String(container),
          ...command,
        ]);
        return stdout.trim();
      }
      const folder = `/workspaces/${BASE_FOLDER}`;
      await inContainer(
        'git',
        '-c',
        'safe.directory=*',
        '-C',
        folder,
        'switch',
        '-c',
        'c153-mine',
      );
      await inContainer('touch', `${folder}/untracked.txt`);
      const first = {
        volume,
        container,
        bootstraps: await bootstrapContainers(),
      };
      await closeWindow(BASE_FOLDER);
      await startPullRequest(typed);
      await connectedToContainer(BASE_FOLDER, 900_000);
      const [reused] = await containersWith(
        `vsch.local.repository.volume=${volume}`,
      );
      const reconnected = {
        volumes: (await clonedVolumes(typed)).length,
        container: reused,
        branch: await gitOf(volume, BASE_FOLDER, 'branch', '--show-current'),
        untracked: await gitOf(volume, BASE_FOLDER, 'ls-files', '--others'),
        bootstraps: await bootstrapContainers(),
      };
      const windows = windowNames().length;
      const events = lifecycleOf(BASE_FOLDER);
      const unchanged = {
        title: await windowTitle(BASE_FOLDER),
        indicator: await statusBarText(BASE_FOLDER, 'status.host'),
      };
      const seen = sampledWindow(BASE_FOLDER);
      await startPullRequest(typed, BASE_FOLDER);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const sampled = await seen();
      deepStrictEqual(
        {
          reconnected,
          nothing: {
            remoteName: (await windowState(BASE_FOLDER)).remoteName,
            reloads: lifecycleOf(BASE_FOLDER) - events,
            windows: windowNames().length - windows,
            dialogs: sampled.dialogs,
            messages: sampled.messages,
            titles: sampled.titles,
            hosts: sampled.hosts,
            volumes: (await clonedVolumes(typed)).length,
            containers: (
              await containersWith(`vsch.local.repository.volume=${volume}`)
            ).length,
          },
        },
        {
          reconnected: {
            volumes: 1,
            container: first.container,
            branch: 'c153-mine',
            untracked: 'untracked.txt',
            bootstraps: first.bootstraps,
          },
          nothing: {
            remoteName: 'dev-container',
            reloads: 0,
            windows: 0,
            dialogs: [],
            messages: [],
            titles: [unchanged.title],
            hosts: [unchanged.indicator],
            volumes: 1,
            containers: 1,
          },
        },
      );
    } finally {
      await closeWindow(BASE_FOLDER).catch(() => undefined);
      await removeClone(typed);
    }
  });

  it('F-0703 AC-9, AC-11 (c153-same-no-config): by BR-5 and 6.1 the base repository’s own branch is checked out tracking origin with one key, and a repository with no configuration opens the picker, Escape shows S414 and Cancel keeps the volume on that branch', async () => {
    const typed = `${BARE}/pull/1`;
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
          branch: 'feature',
          remotes: ['origin'],
          upstream: 'origin/feature',
          ownerNumbers: 'branch.feature.github-pr-owner-number acme#bare#1',
          remoteMarks: '',
        },
        mustSelect: true,
        buttons: coreButtons(['Cancel', 'Select Configuration']),
        bootstraps: 0,
        remoteName: null,
      },
    );
    await closeWindow(left);
    await removeClone(typed);
  });

  it('F-0703 AC-26 (c153-deleted-fork-branch): by 7.E5 a fork whose branch is gone fails with S193 and its four buttons, and the volume keeps the base repository’s default branch with the fork’s remote added', async () => {
    const typed = `${BASE}/pull/3`;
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
          `Git clone failed. Error: Failed to checkout the repository ${clonedFrom('acme/base')}.`,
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
        buttons: cloneFailureButtons(),
        facts: {
          branch: 'main',
          remotes: ['forker', 'origin'],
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
    const typed = `${BASE}/pull/4`;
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
          `Git clone failed. Error: Failed to checkout the repository ${clonedFrom('acme/base')}.`,
        ),
        buttons: dialog.buttons,
        facts,
      },
      {
        shown: true,
        buttons: cloneFailureButtons(),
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
  it('F-0703 AC-9, AC-11 (c153-same-template): by BR-5 and 6.1 a template chosen for a repository with no configuration connects on the pull request’s own branch with the new files uncommitted', async () => {
    const typed = `${BARE}/pull/1`;
    await removeClone(typed);
    await startPullRequest(typed);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    await chooseQuickPickRow(BARE_FOLDER, 'Alpine');
    await takeOptionScreen(BARE_FOLDER, ALPINE_OPTION);
    await takeFeatureScreen(BARE_FOLDER);
    await connectedToContainer(BARE_FOLDER, 900_000);
    const volume = await volumeOf(typed);
    const facts = await cloneFactsOf(volume, BARE_FOLDER);
    const status = await gitOf(volume, BARE_FOLDER, 'status', '--short');
    await closeWindow(BARE_FOLDER);
    deepStrictEqual(
      {
        branch: facts.branch,
        remotes: facts.remotes,
        uncommitted: status.includes('.devcontainer'),
      },
      {
        branch: 'feature',
        remotes: ['origin'],
        uncommitted: true,
      },
    );
    await removeClone(typed);
  });

  it('F-0703 AC-26 (c153-retry): by 7.E5 Retry after a deleted head branch connects to a dev container on the base repository’s default branch, with no dialog and no pull request key', async () => {
    const typed = `${BASE}/pull/4`;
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
