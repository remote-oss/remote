import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  openEmptyWindows,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {configFileUriOf, coreButtons} from '../windows/platform-forms.ts';
import {
  startServedRepository,
  startUidUpdateRepository,
} from '../windows/broken-repository.ts';
import {
  ALPINE_OPTION,
  takeFeatureScreen,
  takeOptionScreen,
} from '../windows/authoring-support.ts';
import {
  FOLDER,
  REPOSITORY,
  bootstrapContainers,
  clonedVolumes,
  containersWith,
  dockerLines,
  removeClone,
  startClone,
} from './volume-clones.ts';
import {expectedVolumeStart, volumeStartIn} from './open-workspace-start.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  pressEscape,
  quickPickFacts,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** A branch URL of the repository whose branch doesn't exist: it passes the pre-check, and the clone fails. */
const NO_BRANCH = `${REPOSITORY}/tree/no-such-branch-c151`;

/** A public repository with no dev container configuration, and its folder. */
const BARE = 'https://github.com/octocat/Hello-World';
const BARE_FOLDER = 'Hello-World';

/** The repository's configuration in its volume, as the container's `devcontainer.config_file` label names it. */
const CONFIG_IN_VOLUME = `/workspaces/${FOLDER}/.devcontainer/devcontainer.json`;

/** The folder of the clone of the repository whose configuration asks for the account id update, and its window. */
const UID_FOLDER = 'uid-true';

/** Lists the folder `folder` of volume `volume` in a throwaway container: its entries, or `missing`. */
async function folderOfVolume(volume: string, folder: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'run',
    '--rm',
    '--volume',
    `${volume}:/w`,
    'alpine:3.20',
    'sh',
    '-c',
    'ls -A "/w/$0" 2>/dev/null | tr "\\n" " " || echo missing; [ -d "/w/$0" ] || echo missing',
    folder,
  ]);
  return stdout.trim();
}

/** The value of the label `label` of container `containerId`. */
async function labelOfContainer(
  containerId: string,
  label: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    `{{index .Config.Labels "${label}"}}`,
    containerId,
  ]);
  return stdout.trim();
}

/** What `docker inspect` gives for container `containerId` through the Go template `template`. */
async function inspectedOf(
  containerId: string,
  template: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    template,
    containerId,
  ]);
  return stdout.trim();
}

/** The configuration of the repository under a root of the user's: an image that starts without a build. */
const ROOT_CONFIGURATION =
  '{"image": "mcr.microsoft.com/devcontainers/javascript-node:5-26-trixie"}\n';

/** A root of the user's repository configurations holding `folders`, each with a configuration, made afresh. */
function repositoryRoot(name: string, folders: readonly string[]): string {
  const root = path.join(variable('HARNESS_RUN_FOLDER'), name);
  rmSync(root, {recursive: true, force: true});
  for (const folder of folders) {
    const file = path.join(root, folder, '.devcontainer', 'devcontainer.json');
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, ROOT_CONFIGURATION);
  }
  return root;
}
/** Whether the dev container of the clone in `volume` runs a `-uid` image, and the ids of its `node` account. */
async function accountOf(
  volume: string,
): Promise<{uidImage: boolean; accountIds: string}> {
  const [devContainer = ''] = await containersWith(
    `vsch.local.repository.volume=${volume}`,
  );
  const image = await execFileAsync('docker', [
    'inspect',
    '-f',
    '{{.Config.Image}}',
    devContainer,
  ]);
  const accountIds = await execFileAsync('docker', [
    'exec',
    devContainer,
    'sh',
    '-c',
    'echo "$(id -u node):$(id -g node)"',
  ]);
  return {
    uidImage: image.stdout.trim().endsWith('-uid'),
    accountIds: accountIds.stdout.trim(),
  };
}

describe('Clone Repository in Container Volume (card containers-151)', function () {
  this.timeout(1_200_000);
  before(async () => {
    await removeClone(REPOSITORY);
    await removeClone(NO_BRANCH);
    await removeClone(BARE);
  });

  after(async () => {
    await removeClone(REPOSITORY);
    await removeClone(NO_BRANCH);
    await removeClone(BARE);
  });

  it('F-0701 AC-6, AC-7, F-0416 AC-41 (c151-clone-url-part): a typed URL clones into a new unique volume through a bootstrap, connects the reloaded window, and the bootstrap is gone within 20 s; the clone’s non-root account keeps its own ids, from no -uid image', async () => {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 900_000);
    const connectedAt = Date.now();
    await waitFor(
      'the bootstrap container to go',
      async () => (await bootstrapContainers()).length === 0,
      20_000,
    );
    const volumes = await clonedVolumes(REPOSITORY);
    const volume = String(volumes[0]?.split(' ')[0]);
    const devContainers = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    const account = await accountOf(volume);
    deepStrictEqual(
      {
        volumes: volumes.map(line =>
          line.replace(/-[0-9a-f]{64} /, '-<digest> '),
        ),
        devContainers: devContainers.length,
        configFile: await labelOfContainer(
          String(devContainers[0]),
          'devcontainer.config_file',
        ),
        remoteName: (await windowState(FOLDER)).remoteName,
        withinTwentySeconds: Date.now() - connectedAt <= 20_000,
        ...account,
      },
      {
        volumes: [`${FOLDER}-<digest> true`],
        devContainers: 1,
        configFile: `file://${CONFIG_IN_VOLUME}`,
        remoteName: 'dev-container',
        withinTwentySeconds: true,
        uidImage: false,
        accountIds: '1000:1000',
      },
    );
    await closeWindow(FOLDER);
  });

  it('F-0701 AC-10, AC-33 (c151-no-branch-part): a branch that doesn’t exist fails with S193 and git’s text, leaves its volume an empty folder, and Close Remote leaves an empty local window', async () => {
    const known = openEmptyWindows();
    await startClone(NO_BRANCH);
    const dialog = await waitForDialog(FOLDER, 900_000);
    const volumes = await clonedVolumes(NO_BRANCH);
    const volume = String(volumes[0]?.split(' ')[0]);
    const folder = await folderOfVolume(volume, FOLDER);
    await answerDialog(FOLDER, 'Close Remote');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    deepStrictEqual(
      {
        detail: dialog.details.startsWith('Git clone failed. '),
        branch: dialog.details.includes(
          'Remote branch no-such-branch-c151 not found in upstream origin',
        ),
        buttons: dialog.buttons,
        volumes: volumes.map(line =>
          line.replace(/-[0-9a-f]{64} /, '-<digest> '),
        ),
        folder,
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        detail: true,
        branch: true,
        buttons: cloneFailureButtons(),
        volumes: [`${FOLDER}-no-such-branch-c151-<digest> true`],
        folder: '',
        bootstraps: 0,
        remoteName: null,
      },
    );
    await closeWindow(left);
  });

  it('F-0701 AC-14 (c151-reuse-part): the same URL again reuses its volume and its dev container: nothing is cloned or built again', async () => {
    const volumesBefore = await clonedVolumes(REPOSITORY);
    const volume = String(volumesBefore[0]?.split(' ')[0]);
    const containersBefore = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    deepStrictEqual(
      [
        await clonedVolumes(REPOSITORY),
        await containersWith(`vsch.local.repository.volume=${volume}`),
      ],
      [volumesBefore, containersBefore],
    );
    await closeWindow(FOLDER);
  });

  it('F-0302 AC-16 (c302-former-label): a container made the 0.1.0 way, labelled with the plain path, is found and reused when the clone is opened again: it is neither duplicated nor relabelled', async () => {
    const volume = String((await clonedVolumes(REPOSITORY))[0]?.split(' ')[0]);
    const [current = ''] = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    const image = await inspectedOf(current, '{{.Config.Image}}');
    const labelArguments = (
      await inspectedOf(
        current,
        '{{range $key, $value := .Config.Labels}}{{if or (eq $key "vsch.local.repository") (eq $key "vsch.local.repository.volume") (eq $key "vsch.local.repository.folder")}}{{$key}}={{$value}}{{"\\n"}}{{end}}{{end}}',
      )
    )
      .split('\n')
      .filter(line => line !== '')
      .flatMap(line => ['--label', line]);
    await execFileAsync('docker', ['rm', '--force', current]);
    const {stdout: made} = await execFileAsync('docker', [
      'run',
      '--detach',
      ...labelArguments,
      '--label',
      `devcontainer.config_file=${CONFIG_IN_VOLUME}`,
      '--mount',
      `type=volume,source=${volume},target=/workspaces`,
      image,
      'sleep',
      'infinity',
    ]);
    const former = made.trim();
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    const containers = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    deepStrictEqual(
      [
        containers.map(containerId => former.startsWith(containerId)),
        await labelOfContainer(former, 'devcontainer.config_file'),
      ],
      [[true], CONFIG_IN_VOLUME],
    );
    await closeWindow(FOLDER);
  });

  /**
   * Opens the clone, closes its window, reopens the same URL `delay` milliseconds later, and gives the containers of its
   * volume before, and all and running 12 s after the reopened window connected.
   */
  async function reopenedAfter(delay: number): Promise<string[][]> {
    const volume = String((await clonedVolumes(REPOSITORY))[0]?.split(' ')[0]);
    const label = `vsch.local.repository.volume=${volume}`;
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    const containers = await containersWith(label);
    await closeWindow(FOLDER);
    await new Promise(resolve => setTimeout(resolve, delay));
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    // Past the closed window's 10 s check, with this window connected.
    await new Promise(resolve => setTimeout(resolve, 12_000));
    const after = [
      containers,
      await containersWith(label),
      await dockerLines('ps', '-q', '--filter', `label=${label}`),
    ];
    await closeWindow(FOLDER);
    return after;
  }

  it("F-0701 AC-14 (c2645-reuse-in-delay): the same URL reopened inside the closed window's delay reuses the running container, which its check then leaves running", async () => {
    const [containers, all, running] = await reopenedAfter(8000);
    deepStrictEqual([all, running], [containers, containers]);
  });

  it("F-0701 AC-14 (c2645-reuse-at-check): the same URL reopened right at the closed window's check, while its stop may run, connects and leaves the container running", async () => {
    const [containers, all, running] = await reopenedAfter(10_200);
    deepStrictEqual([all, running], [containers, containers]);
  });

  it('F-0701 AC-9 (c151-no-config-part): a clone with no configuration opens the template picker; Escape shows S414, and Cancel leaves an empty local window, the volume kept with no configuration', async () => {
    const known = openEmptyWindows();
    await startClone(BARE);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    await pressEscape(BARE_FOLDER);
    const dialog = await waitForDialog(BARE_FOLDER);
    await answerDialog(BARE_FOLDER, 'Cancel');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    const volume = String((await clonedVolumes(BARE))[0]?.split(' ')[0]);
    const folder = await folderOfVolume(volume, BARE_FOLDER);
    deepStrictEqual(
      {
        mustSelect: `${dialog.message} ${dialog.details}`.includes(
          'You must select a container configuration since the repository does not contain a dev container configuration.',
        ),
        buttons: dialog.buttons,
        readme: folder.split(' ').includes('README'),
        configuration: folder.includes('.devcontainer'),
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        mustSelect: true,
        buttons: coreButtons(['Cancel', 'Select Configuration']),
        readme: true,
        configuration: false,
        bootstraps: 0,
        remoteName: null,
      },
    );
    await closeWindow(left);
  });

  it('F-0802 AC-1 (c151-no-config-screen): a clone with no configuration opens the template screen: non-modal, one choice, the template placeholder, no Back button, titled as the add command is', async () => {
    const known = openEmptyWindows();
    await removeClone(BARE);
    await startClone(BARE);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    const facts = await quickPickFacts(BARE_FOLDER);
    await pressEscape(BARE_FOLDER);
    await waitForDialog(BARE_FOLDER);
    await answerDialog(BARE_FOLDER, 'Cancel');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    deepStrictEqual(facts, {
      title: 'Add Dev Container Configuration Files',
      placeholder:
        'Select a container configuration template or enter a custom template id',
      titleButtons: [],
      multiSelect: false,
    });
    await closeWindow(left);
  });

  it('F-0701 AC-8 (c151-template-part): a template picked for a clone with no configuration is written into the clone, and the window connects to its container', async () => {
    await removeClone(BARE);
    await startClone(BARE);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    await chooseQuickPickRow(BARE_FOLDER, 'Alpine');
    await takeOptionScreen(BARE_FOLDER, ALPINE_OPTION);
    await takeFeatureScreen(BARE_FOLDER);
    await connectedToContainer(BARE_FOLDER, 900_000);
    const volume = String((await clonedVolumes(BARE))[0]?.split(' ')[0]);
    deepStrictEqual(
      {
        readme: (await folderOfVolume(volume, BARE_FOLDER))
          .split(' ')
          .includes('README'),
        configuration: (
          await folderOfVolume(volume, `${BARE_FOLDER}/.devcontainer`)
        )
          .split(' ')
          .includes('devcontainer.json'),
        remoteName: (await windowState(BARE_FOLDER)).remoteName,
      },
      {readme: true, configuration: true, remoteName: 'dev-container'},
    );
    await closeWindow(BARE_FOLDER);
  });

  it('F-0102 AC-12 (c4245-mirrored): with either key of the repository configuration paths naming a root that holds the clone’s <host>/<owner>/<repo> folder, a clone with no configuration shows no picker and connects to a container built from that file', async () => {
    const root = repositoryRoot('c4245-mirrored', [
      'github.com/octocat/Hello-World',
    ]);
    const file = path.join(
      root,
      'github.com',
      'octocat',
      'Hello-World',
      '.devcontainer',
      'devcontainer.json',
    );
    const built: unknown[] = [];
    for (const key of [
      'dev.containers.repositoryConfigurationPaths',
      'remote.containers.repositoryConfigurationPaths',
    ]) {
      await removeClone(BARE);
      await setUserSetting(key, [root]);
      try {
        await startClone(BARE);
        await connectedToContainer(BARE_FOLDER, 900_000);
        const volume = String((await clonedVolumes(BARE))[0]?.split(' ')[0]);
        const devContainers = await containersWith(
          `vsch.local.repository.volume=${volume}`,
        );
        built.push({
          devContainers: devContainers.length,
          configFile: await labelOfContainer(
            String(devContainers[0]),
            'devcontainer.config_file',
          ),
          workspace: await inspectedOf(
            String(devContainers[0]),
            '{{range .Mounts}}{{if eq .Destination "/workspaces"}}{{.Type}}{{end}}{{end}}',
          ),
          remoteName: (await windowState(BARE_FOLDER)).remoteName,
        });
        await closeWindow(BARE_FOLDER);
      } finally {
        await setUserSetting(key, undefined);
        await removeClone(BARE);
      }
    }
    const expected = {
      devContainers: 1,
      configFile: configFileUriOf(file),
      workspace: 'volume',
      remoteName: 'dev-container',
    };
    deepStrictEqual(built, [expected, expected]);
  });

  it('F-0102 AC-12 (c4245-other-shapes): with either key, a root that holds the repository only as <host>/<repo>, a bare name, <host>/<owner>/<repo>.git or unknown-owner/<repo> leaves the template picker, and no container is built from a file under it', async () => {
    const root = repositoryRoot('c4245-shapes', [
      'github.com/Hello-World',
      'Hello-World',
      'github.com/octocat/Hello-World.git',
      'unknown-owner/Hello-World',
    ]);
    const outcomes: unknown[] = [];
    for (const key of [
      'dev.containers.repositoryConfigurationPaths',
      'remote.containers.repositoryConfigurationPaths',
    ]) {
      await removeClone(BARE);
      await setUserSetting(key, [root]);
      const known = openEmptyWindows();
      try {
        await startClone(BARE);
        await waitForQuickPick(BARE_FOLDER, 900_000);
        await pressEscape(BARE_FOLDER);
        await waitForDialog(BARE_FOLDER);
        await answerDialog(BARE_FOLDER, 'Cancel');
        let left = '';
        await waitFor(
          'an empty local window',
          () => {
            left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
            return left !== '';
          },
          60_000,
        );
        const volume = String((await clonedVolumes(BARE))[0]?.split(' ')[0]);
        outcomes.push({
          containers: (
            await containersWith(`vsch.local.repository.volume=${volume}`)
          ).length,
          remoteName: (await windowState(left)).remoteName,
        });
        await closeWindow(left);
      } finally {
        await setUserSetting(key, undefined);
        await removeClone(BARE);
      }
    }
    const expected = {containers: 0, remoteName: null};
    deepStrictEqual(outcomes, [expected, expected]);
  });

  it('F-0416 AC-41 (c4099-uid-true-clone): by the platform table, a clone whose configuration asks for the account id update connects, and its account keeps its own ids, from no -uid image', async () => {
    const repository = await startUidUpdateRepository();
    try {
      await removeClone(repository.url);
      await startClone(repository.url);
      await connectedToContainer(UID_FOLDER, 900_000);
      const volume = String(
        (await clonedVolumes(repository.url))[0]?.split(' ')[0],
      );
      deepStrictEqual(
        {
          remoteName: (await windowState(UID_FOLDER)).remoteName,
          ...(await accountOf(volume)),
        },
        {remoteName: 'dev-container', uidImage: false, accountIds: '1000:1000'},
      );
      await closeWindow(UID_FOLDER);
    } finally {
      await removeClone(repository.url);
      await repository.stop();
    }
  });

  /** The status and exit code of container `containerId` once a second for `seconds`, from now: its first states and when it first was not running. */
  async function watchedFor(
    containerId: string,
    seconds: number,
  ): Promise<{stoppedAfter: number | undefined; last: string}> {
    let stoppedAfter: number | undefined;
    let last = '';
    for (let second = 0; second <= seconds; second += 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '-f',
        '{{.State.Status}} {{.State.ExitCode}}',
        containerId,
      ]);
      last = stdout.trim();
      if (stoppedAfter === undefined && !last.startsWith('running')) {
        stoppedAfter = second;
      }
    }
    return {stoppedAfter, last};
  }

  it('F-0501 AC-12 (c4730-clone-close): closing the window of a volume clone stops its container, Exited (0) and not removed, 8 to 25 s later, and with shutdownAction none it stays running for 45 s; the folder flow is the rows of F-0417, and the profile-reset close of 7.E4 is the observer’s way of closing the window', async () => {
    const found: unknown[] = [];
    for (const [name, configuration] of [
      [
        'close-stop',
        {image: 'mcr.microsoft.com/devcontainers/javascript-node:22'},
      ],
      [
        'close-none',
        {
          image: 'mcr.microsoft.com/devcontainers/javascript-node:22',
          shutdownAction: 'none',
        },
      ],
    ] as const) {
      const repository = await startServedRepository(name, name, {
        '.devcontainer/devcontainer.json': `${JSON.stringify(configuration)}\n`,
      });
      try {
        await removeClone(repository.url);
        await startClone(repository.url);
        await connectedToContainer(name, 900_000);
        const volume = String(
          (await clonedVolumes(repository.url))[0]?.split(' ')[0],
        );
        const [containerId = ''] = await containersWith(
          `vsch.local.repository.volume=${volume}`,
        );
        await closeWindow(name);
        const outcome = await watchedFor(
          containerId,
          name === 'close-stop' ? 30 : 45,
        );
        found.push({
          name,
          stoppedAfter:
            outcome.stoppedAfter !== undefined &&
            outcome.stoppedAfter >= 8 &&
            outcome.stoppedAfter <= 25,
          never: outcome.stoppedAfter === undefined,
          last: outcome.last,
          kept: (await containersWith(`vsch.local.repository.volume=${volume}`))
            .length,
        });
      } finally {
        await removeClone(repository.url);
        await repository.stop();
      }
    }
    deepStrictEqual(found, [
      {
        name: 'close-stop',
        stoppedAfter: true,
        never: false,
        last: 'exited 0',
        kept: 1,
      },
      {
        name: 'close-none',
        stoppedAfter: false,
        never: true,
        last: 'running 0',
        kept: 1,
      },
    ]);
  });

  it('F-0404 AC-32 (c3256-volume-clone): in a window cloned into a volume, Open Workspace in Container starts its file dialog at the local home and lists its entries, never /workspaces, and Escape changes nothing', async () => {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 900_000);
    try {
      deepStrictEqual(await volumeStartIn(FOLDER), expectedVolumeStart());
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
    }
  });
});
