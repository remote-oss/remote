import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  callCommand,
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  inWindow,
  openEmptyWindows,
  openWindowNames,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {closeStrayWindows, setUserSetting} from '../windows/folder-windows.ts';
import {rowsWhen, VIEW} from '../windows/dev-containers-view.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {configFileUriOf, coreButtons} from '../windows/platform-forms.ts';
import {
  startServedRepository,
  startUidUpdateRepository,
} from '../windows/broken-repository.ts';
import {
  ALPINE_OPTION,
  FEATURES_PLACEHOLDER,
  pickShown,
  takeFeatureScreen,
  indicatorMenu,
  indicatorRows,
  ownMenuPartOf,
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
  detailedQuickPickRows,
  dialogOf,
  notificationButtons,
  notificationCentre,
  notificationSources,
  notifications,
  pageFocusFacts,
  paletteRows,
  pressEscape,
  quickPickFacts,
  rememberPage,
  rowContextMenu,
  rowTooltipLines,
  statusBarText,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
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

/** The top-level `name` of the configuration `.devcontainer/devcontainer.json` (comments allowed) of folder `folder` of volume `volume`. */
async function configurationNameOf(
  volume: string,
  folder: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'run',
    '--rm',
    '--volume',
    `${volume}:/w`,
    'alpine:3.20',
    'cat',
    `/w/${folder}/.devcontainer/devcontainer.json`,
  ]);
  const match = /^[ \t]?"name"\s*:\s*"([^"]*)"/m.exec(stdout);
  if (match === null) {
    throw new Error(`the configuration of ${folder} names no "name"`);
  }
  return String(match[1]);
}

/** Waits up to 10 s until the quick input of the folder window `name` holds the keyboard, or fails with the focus facts of its page. */
async function waitForQuickInputFocus(name: string): Promise<void> {
  const prefix = `[${name}]: `;
  let facts = '';
  try {
    await waitFor(
      `the quick input of window ${name} to hold the keyboard`,
      async () => {
        facts =
          (await pageFocusFacts()).find(each => each.startsWith(prefix)) ?? '';
        const active = (
          JSON.parse(facts.slice(prefix.length)) as {active: string | null}
        ).active;
        return active?.includes('input') ?? false;
      },
      10_000,
    );
  } catch (caught) {
    throw new Error(`${String(caught)}; the page’s focus facts: ${facts}`, {
      cause: caught,
    });
  }
}

/** What `git` run with `gitArguments` in the folder `folder` of the workspaces of container `containerId` prints, the folder trusted whoever owns it. */
async function gitOf(
  containerId: string,
  folder: string,
  gitArguments: readonly string[],
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'git',
    '-c',
    `safe.directory=/workspaces/${folder}`,
    '-C',
    `/workspaces/${folder}`,
    ...gitArguments,
  ]);
  return stdout;
}

/** The dialog that the quick pick or screen open in folder window `name` gives to Escape pressed once, after its input holds the keyboard. */
async function escapedDialog(
  name: string,
): Promise<Awaited<ReturnType<typeof waitForDialog>>> {
  await waitForQuickInputFocus(name);
  await pressEscape(name);
  return waitForDialog(name);
}

/** The facts of the pick that folder window `name` shows again after the screen before it closed: the screen's own closing is waited for, so the read is not of the screen that is leaving. */
async function reopenedPick(name: string) {
  await waitFor(
    `the screen of window ${name} to close`,
    async () => (await quickPickFacts(name)) === undefined,
    15_000,
  );
  await waitForQuickPick(name, 60_000);
  return quickPickFacts(name);
}

/** The value of the label `label` of volume `volume`. */
async function labelOfVolume(volume: string, label: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'volume',
    'inspect',
    '--format',
    `{{index .Labels "${label}"}}`,
    volume,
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
  beforeEach(closeStrayWindows);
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

  it('F-0701 AC-6, AC-7, F-0416 AC-41 (c151-clone-url): a typed URL clones into a new unique volume through a bootstrap, shows S074’s suffix while cloning, connects the reloaded window titled with the configuration’s name under the run’s title template, the host item naming it, the branch item showing the clone’s branch and the Synchronize Changes item shown, the same URL again reusing the volume with no new one, and the bootstrap is gone within 20 s; the clone’s non-root account keeps its own ids, from no -uid image', async () => {
    await startClone(REPOSITORY);
    await waitFor(
      'the cloning notification',
      async () =>
        (await notifications(FOLDER)).some(each =>
          each.endsWith(': Cloning Repository'),
        ),
      300_000,
    );
    await connectedToContainer(FOLDER, 900_000);
    const connectedAt = Date.now();
    await waitFor(
      'the bootstrap container to go',
      async () => (await bootstrapContainers()).length === 0,
      20_000,
    );
    const withinTwentySeconds = Date.now() - connectedAt <= 20_000;
    const volumes = await clonedVolumes(REPOSITORY);
    const volume = String(volumes[0]?.split(' ')[0]);
    const devContainers = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    await waitFor(
      'the branch item',
      async () => (await statusBarText(FOLDER, 'status.scm.0')) !== '',
      120_000,
    );
    const account = await accountOf(volume);
    const name = await configurationNameOf(volume, FOLDER);
    const connected = {
      title: await windowTitle(FOLDER),
      host: await statusBarText(FOLDER, 'status.host'),
      branch: await statusBarText(FOLDER, 'status.scm.0'),
      synchronize: await statusItem(FOLDER, 'status.scm.1'),
      cloned: (
        await gitOf(String(devContainers[0]), FOLDER, [
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ])
      ).trim(),
    };
    await closeWindow(FOLDER);
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    const reused = await clonedVolumes(REPOSITORY);
    deepStrictEqual(
      {
        title: connected.title,
        host: connected.host.endsWith(`Dev Container: ${name}`),
        branch: connected.branch,
        synchronize: connected.synchronize.ariaLabel,
        reused,
        volumes: volumes.map(line =>
          line.replace(/-[0-9a-f]{64} /, '-<digest> '),
        ),
        devContainers: devContainers.length,
        configFile: await labelOfContainer(
          String(devContainers[0]),
          'devcontainer.config_file',
        ),
        remoteName: (await windowState(FOLDER)).remoteName,
        withinTwentySeconds,
        ...account,
      },
      {
        title: `[${FOLDER} [Dev Container: ${name}]]`,
        host: true,
        branch: connected.cloned,
        synchronize: `${FOLDER} (Git) - Synchronize Changes`,
        reused: volumes,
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

  it('F-0701 AC-10, AC-33 (c151-no-branch): a branch that doesn’t exist fails with S193 and git’s text, leaves its volume labeled with the branch and holding only the empty folder, with no container, and Close Remote leaves an empty local window with no Disconnected state between, titled under the run’s title template and its indicator showing only its remote icon', async () => {
    await rememberPage('local');
    const known = openEmptyWindows();
    await startClone(NO_BRANCH);
    const dialog = await waitForDialog(FOLDER, 900_000);
    const volumes = await clonedVolumes(NO_BRANCH);
    const volume = String(volumes[0]?.split(' ')[0]);
    const folder = await folderOfVolume(volume, FOLDER);
    const root = await folderOfVolume(volume, '');
    const branchLabel = await labelOfVolume(
      volume,
      'vsch.local.repository.branch',
    );
    const containers = (
      await containersWith(`vsch.local.repository.volume=${volume}`)
    ).length;
    const hostItems: Array<[number, string]> = [];
    const polling = new AbortController();
    const poll = (async () => {
      while (!polling.signal.aborted) {
        hostItems.push([
          Date.now(),
          await statusBarText(FOLDER, 'status.host').catch(() => ''),
        ]);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    })();
    const clicked = Date.now();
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
    polling.abort();
    await poll;
    const indicator = await statusItem(left, 'status.host');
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
        root,
        branchLabel,
        containers,
        disconnected: hostItems
          .filter(
            ([when, text]) => when >= clicked && text.includes('Disconnected'),
          )
          .map(([, text]) => text),
        title: await windowTitle(left),
        indicator: [indicator.text, indicator.ariaLabel],
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        detail: true,
        branch: true,
        buttons: cloneFailureButtons(),
        volumes: [`${FOLDER}-no-such-branch-c151-<digest> true`],
        folder: '',
        root: FOLDER,
        branchLabel: 'no-such-branch-c151',
        containers: 0,
        disconnected: [],
        title: '[]',
        indicator: ['', 'remote'],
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

  it('F-0901 AC-27 (c3659-volume-tooltip): in the window of a volume clone, the row of its container keeps its label, description and icon and has the four-line tooltip: the label and name, owner/repo, the volume, Connected', async () => {
    const volume = String((await clonedVolumes(REPOSITORY))[0]?.split(' ')[0]);
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 600_000);
    const [containerId = ''] = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    const name = (await inspectedOf(containerId, '{{.Name}}')).replace(
      /^\//,
      '',
    );
    await inWindow(FOLDER, 'workbench.view.remote');
    const rows = await rowsWhen(FOLDER, shown =>
      shown.some(each => each.label === FOLDER),
    );
    const ownRow = rows.find(each => each.label === FOLDER);
    const lines = await rowTooltipLines(FOLDER, VIEW, FOLDER);
    await closeWindow(FOLDER);
    deepStrictEqual(
      {
        label: ownRow?.label,
        description: ownRow?.description,
        icon: ownRow?.icon,
        lines,
      },
      {
        label: FOLDER,
        description: name,
        icon: 'vm-active.svg',
        lines: [
          `${FOLDER} (${name})`,
          'microsoft/vscode-remote-try-node',
          volume,
          'Connected',
        ],
      },
    );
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

  it('F-0701 AC-9 (c151-no-config): a clone with no configuration opens the template picker; steps 2, 4 and 5 (Escape on it, on its option screen or on its Select Features screen shows S414, Select Configuration reopens the same picker from scratch, and Cancel leaves an empty local window, the volume kept with no configuration); 6.1 step 6’s Escape is F-0805 AC-21’s, rc#161', async () => {
    const known = openEmptyWindows();
    await startClone(BARE);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    const first = await quickPickFacts(BARE_FOLDER);
    const screens = [ALPINE_OPTION, FEATURES_PLACEHOLDER];
    const dialogs = [];
    const reopened = [];
    for (const reached of [0, 1, 2]) {
      if (reached > 0) {
        await waitForQuickInputFocus(BARE_FOLDER);
        await chooseQuickPickRow(BARE_FOLDER, 'Alpine');
        for (const screen of screens.slice(0, reached - 1)) {
          await takeOptionScreen(BARE_FOLDER, screen);
        }
        await pickShown(BARE_FOLDER, String(screens[reached - 1]));
      }
      dialogs.push(await escapedDialog(BARE_FOLDER));
      await answerDialog(BARE_FOLDER, 'Select Configuration');
      reopened.push(await reopenedPick(BARE_FOLDER));
    }
    dialogs.push(await escapedDialog(BARE_FOLDER));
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
        reopened,
        mustSelect: dialogs.map(dialog =>
          `${dialog.message} ${dialog.details}`.includes(
            'You must select a container configuration since the repository does not contain a dev container configuration.',
          ),
        ),
        buttons: dialogs.map(dialog => dialog.buttons),
        readme: folder.split(' ').includes('README'),
        configuration: folder.includes('.devcontainer'),
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        reopened: [first, first, first],
        mustSelect: [true, true, true, true],
        buttons: Array.from({length: 4}, () =>
          coreButtons(['Cancel', 'Select Configuration']),
        ),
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

  it('F-0701 AC-8 (c151-template): a template picked for a clone with no configuration is written into the clone with no dialog first, uncommitted, and the window connects to its container', async () => {
    await removeClone(BARE);
    await startClone(BARE);
    await waitForQuickPick(BARE_FOLDER, 900_000);
    const dialogShown = (await dialogOf(BARE_FOLDER)) !== undefined;
    await chooseQuickPickRow(BARE_FOLDER, 'Alpine');
    await takeOptionScreen(BARE_FOLDER, ALPINE_OPTION);
    await takeFeatureScreen(BARE_FOLDER);
    await connectedToContainer(BARE_FOLDER, 900_000);
    const volume = String((await clonedVolumes(BARE))[0]?.split(' ')[0]);
    const [devContainer = ''] = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    const status = await gitOf(devContainer, BARE_FOLDER, [
      'status',
      '--porcelain',
    ]);
    deepStrictEqual(
      {
        dialogShown,
        uncommitted: status.includes('?? .devcontainer/'),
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
      {
        dialogShown: false,
        uncommitted: true,
        readme: true,
        configuration: true,
        remoteName: 'dev-container',
      },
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

  /** Clones a served repository named `name` into a unique volume, gives `read` the connected window, and closes it. */
  async function readInCloneWindow<Result>(
    name: string,
    read: () => Promise<Result>,
  ): Promise<Result> {
    const repository = await startServedRepository(name, name, {
      '.devcontainer/devcontainer.json': `${JSON.stringify({
        image: 'mcr.microsoft.com/devcontainers/javascript-node:22',
      })}\n`,
    });
    try {
      await removeClone(repository.url);
      await startClone(repository.url);
      await connectedToContainer(name, 900_000);
      const result = await read();
      await closeWindow(name);
      return result;
    } finally {
      await removeClone(repository.url);
      await repository.stop();
    }
  }

  it('F-0504 AC-7 (c-5769-menu-clone): in the window of a unique-volume clone whose remote core does not recognize, the Dev Containers group has the connected items and Close Remote Connection is last', async () => {
    const found = await readInCloneWindow('c5769-menu', async () => {
      await waitFor(
        'the Git extension to hold the clone as a repository',
        async () => {
          const held = await callCommand(
            'c5769-menu',
            'git.api.getRepositories',
          );
          return Array.isArray(held.value) && held.value.length >= 1;
        },
        60_000,
      );
      return {
        rows: await indicatorRows('c5769-menu'),
        repositories: await callCommand(
          'c5769-menu',
          'git.api.getRepositories',
        ),
      };
    });
    // The Install section and the total are core's (remoteIndicator.ts:745-763, #5811); the Git item is core's Git
    // extension's and does not show with a repository open in this window (#5811).
    deepStrictEqual(
      {
        repositories: Array.isArray(found.repositories.value)
          ? found.repositories.value.length >= 1
          : found.repositories,
        own: ownMenuPartOf(found.rows),
        last: found.rows.at(-1)?.label,
      },
      {
        repositories: true,
        own: {
          group: [
            'Open Container Configuration File',
            'New Dev Container...',
            'Attach to Running Container...',
            'Configure Container Features...',
            'Rebuild Container',
            'Reopen Folder Locally',
          ],
          elsewhere: [],
        },
        last: 'Close Remote Connection',
      },
      JSON.stringify(found.rows),
    );
  });

  it('F-0504 AC-9 (c-5769-recent-unique): a unique-volume clone has the File > Open Recent entry <repository> in a unique volume [Dev Container]', async () => {
    const recents = await readInCloneWindow('c5769-recent', async () => {
      await startInWindow('c5769-recent', 'workbench.action.openRecent');
      await waitForQuickPick('c5769-recent', 30_000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      const labels = (await detailedQuickPickRows('c5769-recent')).map(
        entry => entry.label,
      );
      await pressEscape('c5769-recent');
      return labels;
    });
    deepStrictEqual(
      recents[0],
      'c5769-recent in a unique volume [Dev Container]',
    );
  });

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

  it('F-0901 AC-27, F-0406 AC-23 (c5452-volume-row-menu): in the window of a volume clone, the context menu of its own row has the six items of an ordinary dev container window’s connected row, in the same order, with Reopen Folder Locally among them', async () => {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 900_000);
    try {
      await inWindow(FOLDER, 'workbench.view.remote');
      await rowsWhen(FOLDER, shown =>
        shown.some(each => each.label === FOLDER),
      );
      deepStrictEqual(
        (await rowContextMenu(FOLDER, VIEW, FOLDER)).filter(
          entry => entry !== '',
        ),
        [
          'Show Details',
          'Inspect',
          'Show Container Log',
          'Close Workspace',
          'Reopen Folder Locally',
          'Rebuild Container',
        ],
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
    }
  });

  it('F-0406 AC-10, AC-23 (c5452-volume-reopen-s009): in the window of a volume clone the palette lists Reopen Folder Locally, and running it shows that it is not possible in the current context and opens no window', async () => {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 900_000);
    try {
      const listed = (await paletteRows(FOLDER, 'Reopen Folder')).filter(
        entry => entry === 'Dev Containers: Reopen Folder Locally',
      );
      const before = openWindowNames();
      void inWindow(FOLDER, 'remote-containers.reopenLocally').catch(
        () => undefined,
      );
      const text = "'Reopen Locally' not possible in current context.";
      await waitFor(
        'the notice of Reopen Locally',
        async () =>
          (await notificationCentre(FOLDER)).some(each => each.includes(text)),
        30_000,
      );
      deepStrictEqual(
        {
          listed,
          notices: (await notificationCentre(FOLDER)).filter(each =>
            each.includes('not possible in current context'),
          ),
          buttons: await notificationButtons(FOLDER, text),
          sources: await notificationSources(FOLDER, text),
          windows: openWindowNames(),
          remoteName: (await windowState(FOLDER)).remoteName,
        },
        {
          listed: ['Dev Containers: Reopen Folder Locally'],
          notices: [text],
          buttons: [],
          sources: [],
          windows: before,
          remoteName: 'dev-container',
        },
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
    }
  });

  it('F-0406 AC-23 (c5514-volume-indicator): in the window of a volume clone the remote indicator menu lists Reopen Folder Locally', async () => {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, 900_000);
    try {
      deepStrictEqual(
        (await indicatorMenu(FOLDER)).filter(
          entry => entry === 'Reopen Folder Locally',
        ),
        ['Reopen Folder Locally'],
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
    }
  });

  it('F-0704 AC-36 (c5619-buildkit-clone): a repository whose Dockerfile uses RUN --mount=type=cache clones into a volume, builds and connects, with no error dialog and no legacy builder line', async () => {
    const name = 'c5619-buildkit';
    const repository = await startServedRepository(name, name, {
      '.devcontainer/devcontainer.json':
        '{"build": {"dockerfile": "Dockerfile"}}\n',
      '.devcontainer/Dockerfile': `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN --mount=type=cache,target=/tmp/c true\n`,
    });
    try {
      await removeClone(repository.url);
      const mark = containersLog().length;
      await startClone(repository.url);
      await connectedToContainer(name, 900_000);
      const lines = containersLogSince(mark);
      deepStrictEqual(
        {
          dialog: (await dialogOf(name)) === undefined,
          legacy: lines.some(line =>
            line.includes('DEPRECATED: The legacy builder'),
          ),
          buildkitError: lines.some(line =>
            line.includes('the --mount option requires BuildKit'),
          ),
        },
        {dialog: true, legacy: false, buildkitError: false},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeClone(repository.url);
      await repository.stop();
    }
  });
});
