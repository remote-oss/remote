/**
 * @fileoverview Try a Dev Container Sample (card containers-158, part B's first rows): the palette command, the picker
 * of the eight samples, and the question a window in Restricted Mode is asked before anything is cloned. Rows are
 * prefixed `c158-`. The rows that clone take the sample repositories from GitHub.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {clonedVolumes, containersWith, removeClone} from './volume-clones.ts';
import {docker, stateOf} from '../windows/dev-containers-view.ts';
import {
  closeWindow,
  connectedToContainer,
  hexOf,
  openEmptyWindows,
  inWindow,
  runScopedName,
  isTrusted,
  windowNames,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  clickButton,
  detailedQuickPickRows,
  dialogOf,
  inputBoxOf,
  notificationLinks,
  notificationProgress,
  notifications,
  pageText,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  waitForDialog,
  statusBarText,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.trySample';
const TITLE = 'Dev Containers: Try a Dev Container Sample...';
const PLACEHOLDER = 'Select a sample repository to clone in a container volume';
const QUESTION = 'Do you want to continue with trying a sample Dev Container?';

/** The samples, in the order of the picker, with the address each shows beneath it. */
const SAMPLES: Array<[string, string]> = [
  ['C++', 'https://github.com/remote-oss/vscode-remote-try-cpp'],
  ['Go', 'https://github.com/remote-oss/vscode-remote-try-go'],
  ['Java', 'https://github.com/remote-oss/vscode-remote-try-java'],
  ['.NET', 'https://github.com/remote-oss/vscode-remote-try-dotnet'],
  ['Node', 'https://github.com/remote-oss/vscode-remote-try-node'],
  ['PHP', 'https://github.com/remote-oss/vscode-remote-try-php'],
  ['Python', 'https://github.com/remote-oss/vscode-remote-try-python'],
  ['Rust', 'https://github.com/remote-oss/vscode-remote-try-rust'],
];

/** The names of the Docker volumes that exist. */
async function volumeNames(): Promise<string[]> {
  const output = await docker('volume', 'ls', '-q');
  return output === '' ? [] : output.split('\n').sort();
}

/** The ids of the containers that exist, stopped or not. */
async function containerIds(): Promise<string[]> {
  const output = await docker('ps', '-a', '-q', '--no-trunc');
  return output === '' ? [] : output.split('\n').sort();
}

/** The windows there are besides the local one. */
function otherWindows(): string[] {
  return windowNames().filter(name => name !== 'local');
}

/** A folder window of the run, which opens in Restricted Mode in this launch. */
async function restrictedWindow(label: string): Promise<string> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return openFolderWindow(folder);
}

/** The Node sample's address and its folder: the volume, the window and the title carry them. */
const NODE_URL = 'https://github.com/remote-oss/vscode-remote-try-node';
const NODE_FOLDER = 'vscode-remote-try-node';

/** The Go sample's address, folder, and the title of its connected window. */
const GO_URL = 'https://github.com/remote-oss/vscode-remote-try-go';
const GO_FOLDER = 'vscode-remote-try-go';
const GO_TITLE = `[${GO_FOLDER} [Dev Container: Go]]`;

/** The text of the clone warning, which a clone asks once in a profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The URI of a window whose authority names the Node sample: what a link can write, with no record of a pick behind it. */
const CRAFTED_URI = `vscode-remote://dev-container+${hexOf({
  repositoryPath: NODE_URL,
  volumeName: '__UNIQUE__',
  folder: NODE_FOLDER,
  cloneInfo: {urlToClone: NODE_URL},
  inspectVolume: false,
})}/workspaces/${NODE_FOLDER}`;

/** Gives a window in Restricted Mode its trust through the trust editor, which a trusted window is asked nothing in. */
async function trusted(name: string): Promise<void> {
  await inWindow(name, 'workbench.trust.manage');
  await waitFor(
    'the Trust button of the trust editor',
    async () =>
      clickButton(name, 'Trust').then(
        () => true,
        () => false,
      ),
    30_000,
  );
  await waitFor(
    'the window to be trusted',
    async () => (await isTrusted(name)) === true,
    30_000,
  );
}

/** What a window shows while it reloads and connects: its titles, indicators, connecting messages, link and dialogs. */
interface Sampled {
  titles: string[];
  hosts: string[];
  messages: string[];
  bars: string[];
  links: string[];
  dialogs: string[];
}

/** Samples window `name` every 80 ms until the returned function is called, which gives what it saw, each kind sorted. */
function sampledWindow(name: string): () => Promise<Sampled> {
  const titles = new Set<string>();
  const hosts = new Set<string>();
  const messages = new Set<string>();
  const bars = new Set<string>();
  const links = new Set<string>();
  const dialogs = new Set<string>();
  const watch = {done: false};
  const sampling = (async () => {
    while (!watch.done) {
      titles.add(await windowTitle(name).catch(() => ''));
      hosts.add(await statusBarText(name, 'status.host').catch(() => ''));
      const toast = await notificationProgress(
        name,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        messages.add(toast.message);
        bars.add(`${toast.message} | ${toast.progress}`);
        if (toast.message.endsWith(': Cloning Repository')) {
          links.add(
            JSON.stringify(
              await notificationLinks(
                name,
                'Connecting to Dev Container',
              ).catch(() => []),
            ),
          );
        }
      }
      const dialog = await dialogOf(name).catch(() => undefined);
      if (dialog !== undefined) {
        dialogs.add(dialog.message);
      }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  return async () => {
    watch.done = true;
    await sampling;
    titles.delete('');
    hosts.delete('');
    return {
      titles: [...titles].sort(),
      hosts: [...hosts].sort(),
      messages: [...messages].sort(),
      bars: [...bars].sort(),
      links: [...links],
      dialogs: [...dialogs],
    };
  };
}

/** The modification times of the files a clone writes first and last in `volume`'s sample folder: a clone again would renew them. */
function filesOf(volume: string): Promise<string> {
  return docker(
    'run',
    '--rm',
    '--volume',
    `${volume}:/w`,
    'alpine:3.20',
    'stat',
    '-c',
    '%Y %n',
    `/w/${NODE_FOLDER}/.git/HEAD`,
    `/w/${NODE_FOLDER}/.git/config`,
    `/w/${NODE_FOLDER}/package.json`,
  );
}

/** What the window `name` shows of itself and the engine holds, as a pick that was left must leave it. */
async function standingOf(
  name: string,
  except: readonly string[] = [],
): Promise<unknown> {
  return {
    dialog: await dialogOf(name),
    pick: await quickPickOf(name),
    notices: await notifications(name),
    folders: (await windowState(name)).folders.length,
    volumes: await volumeNames(),
    containers: await containerIds(),
    windows: otherWindows().filter(each => !except.includes(each)),
  };
}

/** The name of the Node sample's volume: the folder and the lower-case hex SHA-256 of its address. */
const NODE_VOLUME = `${NODE_FOLDER}-${createHash('sha256').update(NODE_URL).digest('hex')}`;

/** The labels of volume `name` as JSON, or `none` when there is no such volume. */
function labelsOf(name: string): Promise<string> {
  return docker('volume', 'inspect', '-f', '{{json .Labels}}', name).catch(
    () => 'none',
  );
}

/** Removes the clone of the Node sample and every volume of the rows, with the containers that mount them. */
async function wipeNode(...extra: string[]): Promise<void> {
  await removeClone(NODE_URL);
  for (const volume of [NODE_VOLUME, ...extra]) {
    const mounting = await docker(
      'ps',
      '-a',
      '-q',
      '--filter',
      `volume=${volume}`,
    );
    if (mounting !== '') {
      await docker('rm', '-f', ...mounting.split('\n'));
    }
    await docker('volume', 'rm', '-f', volume);
  }
}

/** Copies what volume `from` holds into volume `to`. */
function copied(source: string, target: string): Promise<string> {
  return docker(
    'run',
    '--rm',
    '--volume',
    `${source}:/from`,
    '--volume',
    `${target}:/to`,
    'alpine:3.20',
    'sh',
    '-c',
    'cp -a /from/. /to/',
  );
}

/** The volumes the dev container `container` mounts, as `<destination> <name>` lines. */
function mountsOf(container: string): Promise<string> {
  return docker(
    'inspect',
    '-f',
    '{{range .Mounts}}{{.Destination}} {{.Name}}\n{{end}}',
    container,
  );
}

/** The link of the connecting notification to the log terminal, as the sampler records it. */
const LOG_LINK = JSON.stringify([
  {
    text: 'Connecting to Dev Container (show log)',
    href: 'command:remote-containers.revealLogTerminal',
  },
]);

/** The title and the indicator of the connected Node sample. */
const NODE_TITLE = `[${NODE_FOLDER} [Dev Container: Node.js]]`;
const NODE_HOST = 'Dev Container: Node.js';

/** Opens a trusted window, picks the Node sample in it and gives what the sampled window showed until it connected. */
async function pickedNode(
  label: string,
  whilePickerOpen: () => Promise<void> = () => Promise.resolve(),
): Promise<{
  trigger: string;
  before: string[];
  seen: Sampled;
}> {
  const trigger = await restrictedWindow(label);
  await trusted(trigger);
  const before = windowNames();
  await startInWindow(trigger, COMMAND);
  await waitForQuickPick(trigger, 60_000);
  await whilePickerOpen();
  const stop = sampledWindow(NODE_FOLDER);
  await chooseQuickPickRow(trigger, 'Node');
  let failure: Error | undefined;
  await connectedToContainer(NODE_FOLDER, 600_000).catch((caught: unknown) => {
    failure = caught instanceof Error ? caught : new Error(String(caught));
  });
  const seen = await stop();
  if (failure !== undefined) {
    throw failure;
  }
  return {trigger, before, seen};
}

/**
 * The images the Node and Go samples' dev containers use, as their repositories pin them. A runner that holds neither
 * pulls them inside the first row that connects to each sample, and a pull can outlast a row's 600 s and the launch's
 * quiet limit (the 12-09 macOS night: the Go image took over 11 minutes, c158-connect timed out and the launch was
 * ended in c158-switch, card #5015). They are pulled once here, with a line a minute so the launch is not quiet, so a
 * row's own time is the pick, the clone and the connect.
 */
const SAMPLE_IMAGES = [
  'mcr.microsoft.com/devcontainers/javascript-node:5-26-trixie',
  'mcr.microsoft.com/devcontainers/go:2-1.27-trixie',
];
/** How long the two pulls may take together: a runner's pull of one has taken 11 minutes. */
const PULL_MILLISECONDS = 1_500_000;

/** Pulls `image`, printing a line a minute until it is here and one when it is. */
async function pulled(image: string): Promise<void> {
  const started = Date.now();
  function seconds(): number {
    return Math.round((Date.now() - started) / 1000);
  }
  const ticker = setInterval(() => {
    console.log(`c158: still pulling ${image}, ${String(seconds())} s so far`);
  }, 60_000);
  try {
    await docker('pull', image);
  } finally {
    clearInterval(ticker);
  }
  console.log(`c158: pulled ${image} in ${String(seconds())} s`);
}

describe('Try a Dev Container Sample (card containers-158)', function () {
  this.timeout(600_000);

  before(async function () {
    this.timeout(PULL_MILLISECONDS);
    await Promise.all(SAMPLE_IMAGES.map(pulled));
    await removeClone(NODE_URL);
    await removeClone(GO_URL);
  });

  it('F-0808 AC-1, AC-10 (c158-picker): the palette lists the command, the picker has the placeholder and no title, the eight samples in order each with its address beneath its label and nothing at the right or before it, the first focused, and Escape closes it with no volume, container or window made', async () => {
    const volumes = await volumeNames();
    const containers = await containerIds();
    const windows = otherWindows();
    const listed = await paletteItems('local', TITLE);
    await pressEscape('local');
    await startInWindow('local', COMMAND);
    await waitForQuickPick('local', 60_000);
    const facts = await quickPickFacts('local');
    const inputBox = await inputBoxOf('local');
    const rows = await detailedQuickPickRows('local');
    await pressEscape('local');
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [
        listed.filter(label => label === TITLE),
        [facts?.placeholder, inputBox?.title],
        rows.map(entry => [entry.label.trim(), entry.detail]),
        rows.map(entry => [entry.description, entry.icons]),
        rows.map(entry => entry.focused),
        await volumeNames(),
        await containerIds(),
        otherWindows(),
        await dialogOf('local'),
      ],
      [
        [TITLE],
        [PLACEHOLDER, ''],
        SAMPLES,
        SAMPLES.map(() => ['', []]),
        SAMPLES.map((unused, index) => index === 0),
        volumes,
        containers,
        windows,
        undefined,
      ],
    );
  });

  it('F-0808 AC-2, AC-4, AC-12, AC-14 (c158-connect): picking a sample in a trusted window asks no question and reloads that same window, which shows Opening Remote... and the Cloning Repository stage, the only stage it names, under its link to the log, then connects under the sample’s name, its Explorer header and indicator, with the default branch checked out (the SCM view’s drawing of it is the editor’s own), in a volume named by the hash of its address and labelled with it, with one dev container', async () => {
    const {before, seen} = await pickedNode('c158-connect');
    await new Promise(resolve => setTimeout(resolve, 3000));
    const volumes = await clonedVolumes(NODE_URL);
    const volume = String(volumes[0]?.split(' ')[0]);
    const containers = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    const hash = createHash('sha256').update(NODE_URL).digest('hex');
    deepStrictEqual(
      {
        seen,
        windows: windowNames().filter(each => !before.includes(each)),
        volumes,
        containers: containers.length,
        branch: await docker(
          'exec',
          String(containers[0]),
          'git',
          '-c',
          'safe.directory=*',
          '-C',
          `/workspaces/${NODE_FOLDER}`,
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ),
        title: await windowTitle(NODE_FOLDER),
        notices: await notifications(NODE_FOLDER),
        header: (await pageText(NODE_FOLDER))
          .split('\n')
          .includes(`${NODE_FOLDER} [Dev Container: Node.js]`),
      },
      {
        seen: {
          titles: [NODE_TITLE, `[${NODE_FOLDER}]`],
          hosts: [NODE_HOST, 'Opening Remote...'],
          messages: [
            'Connecting to Dev Container (show log): Cloning Repository',
          ],
          bars: [
            'Connecting to Dev Container (show log): Cloning Repository | discrete',
          ],
          links: [LOG_LINK],
          dialogs: [],
        },
        windows: [NODE_FOLDER],
        volumes: [`${NODE_FOLDER}-${hash} true`],
        containers: 1,
        branch: 'main',
        title: NODE_TITLE,
        notices: [],
        header: true,
      },
    );
    await closeWindow(NODE_FOLDER);
  });

  it('F-0808 AC-2 (c158-consent-asked): the clone warning is still asked for the sample’s own address when it is reached another way, by a window whose authority names it with no record of a pick or by Clone Repository in Container Volume, and Cancel leaves no Docker object', async () => {
    const known = openEmptyWindows();
    const volumes = await volumeNames();
    const containers = await containerIds();
    await inWindow('local', 'acceptance.agent.openWindow', CRAFTED_URI);
    const crafted = await waitForDialog(NODE_FOLDER, 120_000);
    const whileAsked = await volumeNames();
    await answerDialog(NODE_FOLDER, 'Cancel');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    await startInWindow(left, 'remote-containers.openRepositoryInUniqueVolume');
    const typed = await waitForDialog(left, 60_000);
    await answerDialog(left, 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      {
        crafted: [crafted.message, [...crafted.buttons].sort()],
        whileAsked,
        typed: [typed.message, [...typed.buttons].sort()],
        pick: await quickPickOf(left),
        volumes: await volumeNames(),
        containers: await containerIds(),
      },
      {
        crafted: [CLONE_WARNING, ['Cancel', 'Got It', 'Learn More']],
        whileAsked: volumes,
        typed: [CLONE_WARNING, ['Cancel', 'Got It', 'Learn More']],
        pick: undefined,
        volumes,
        containers,
      },
    );
    await closeWindow(left);
  });

  it('F-0808 AC-6 (c158-again): picking the sample again from a fresh window, with its container stopped, asks nothing, creates no volume and clones nothing, and restarts the same container', async () => {
    const volumes = await clonedVolumes(NODE_URL);
    const volume = String(volumes[0]?.split(' ')[0]);
    const [container = ''] = await containersWith(
      `vsch.local.repository.volume=${volume}`,
    );
    await waitFor(
      'the container to stop',
      async () => (await stateOf(container)) !== 'running',
      60_000,
    );
    const volumesBefore = await volumeNames();
    const files = await filesOf(volume);
    function imageOf(): Promise<string> {
      return docker('inspect', '-f', '{{.Image}} {{.Config.Image}}', container);
    }
    const image = await imageOf();
    const {before, seen} = await pickedNode('c158-again');
    deepStrictEqual(
      {
        seen: {
          hosts: seen.hosts,
          dialogs: seen.dialogs,
        },
        windows: windowNames().filter(each => !before.includes(each)),
        volumes: await clonedVolumes(NODE_URL),
        files: await filesOf(volume),
        allVolumes: await volumeNames(),
        containers: await containersWith(
          `vsch.local.repository.volume=${volume}`,
        ),
        image: await imageOf(),
        state: await stateOf(container),
        bootstraps: await docker(
          'ps',
          '-a',
          '-q',
          '--filter',
          'ancestor=vsc-volume-bootstrap:latest',
        ),
      },
      {
        seen: {
          hosts: [NODE_HOST, 'Opening Remote...'],
          dialogs: [],
        },
        windows: [],
        volumes,
        files,
        allVolumes: volumesBefore,
        containers: [container],
        image,
        state: 'running',
        bootstraps: '',
      },
    );
    await closeWindow(NODE_FOLDER);
  });

  it('F-0808 AC-7, AC-8 (c158-same): picking the sample a window is connected to again changes nothing, and picking a sample whose running container another window of the installation is connected to leaves the picking window and the other window as they were', async () => {
    await pickedNode('c158-same-a');
    let second = '';
    async function standingWith(name: string): Promise<unknown> {
      return {
        title: await windowTitle(name),
        host: await statusBarText(name, 'status.host'),
        remote: (await windowState(name)).remoteName,
        activations: windowEvents(name).filter(
          each => each.event === 'activated',
        ).length,
        standing: await standingOf(name, [second]),
      };
    }
    async function pickedIn(name: string): Promise<void> {
      await startInWindow(name, COMMAND);
      await waitForQuickPick(name, 60_000);
      await chooseQuickPickRow(name, 'Node');
      await new Promise(resolve => setTimeout(resolve, 8000));
    }
    const connected = await standingWith(NODE_FOLDER);
    await pickedIn(NODE_FOLDER);
    const afterOwn = await standingWith(NODE_FOLDER);
    second = await restrictedWindow('c158-same-b');
    await trusted(second);
    const secondBefore = await standingWith(second);
    await pickedIn(second);
    deepStrictEqual(
      {
        own: afterOwn,
        second: await standingWith(second),
        first: await standingWith(NODE_FOLDER),
      },
      {own: connected, second: secondBefore, first: connected},
    );
    await closeWindow(second);
    await closeWindow(NODE_FOLDER);
  });

  it('F-0808 AC-9 (c158-switch): picking a different sample in a connected window runs the whole flow for it and stops the previous sample’s container within 20 seconds, and picking a sample whose container another window is connected to leaves the picking window on its own sample with both containers running', async function () {
    this.timeout(2_400_000);
    const {trigger} = await pickedNode('c158-switch-a');
    const volumes = await clonedVolumes(NODE_URL);
    const [nodeContainer = ''] = await containersWith(
      `vsch.local.repository.volume=${String(volumes[0]?.split(' ')[0])}`,
    );
    async function picked(name: string, label: string): Promise<void> {
      await startInWindow(name, COMMAND);
      await waitForQuickPick(name, 60_000);
      await chooseQuickPickRow(name, label);
    }
    const pickedAt = Date.now();
    await picked(NODE_FOLDER, 'Go');
    let stoppedAfter = -1;
    await waitFor(
      'the Node container to stop',
      async () => {
        if ((await stateOf(nodeContainer)) !== 'running') {
          stoppedAfter = (Date.now() - pickedAt) / 1000;
          return true;
        }
        return false;
      },
      120_000,
    );
    await connectedToContainer(GO_FOLDER, 1_200_000);
    const goVolumes = await clonedVolumes(GO_URL);
    const [goContainer = ''] = await containersWith(
      `vsch.local.repository.volume=${String(goVolumes[0]?.split(' ')[0])}`,
    );
    const goFacts = {
      title: await windowTitle(GO_FOLDER),
      host: await statusBarText(GO_FOLDER, 'status.host'),
    };
    // Another window takes the Node sample again: its container runs for it, and the Go window picks it too.
    const other = await restrictedWindow('c158-switch-b');
    await trusted(other);
    await picked(other, 'Node');
    await connectedToContainer(NODE_FOLDER, 600_000);
    const activations = windowEvents(GO_FOLDER).filter(
      each => each.event === 'activated',
    ).length;
    await picked(GO_FOLDER, 'Node');
    await new Promise(resolve => setTimeout(resolve, 8000));
    deepStrictEqual(
      {
        stopsInTime: stoppedAfter >= 0 && stoppedAfter <= 20,
        goFacts,
        goVolumes: goVolumes.length,
        title: await windowTitle(GO_FOLDER),
        host: await statusBarText(GO_FOLDER, 'status.host'),
        reloaded:
          windowEvents(GO_FOLDER).filter(each => each.event === 'activated')
            .length - activations,
        dialog: await dialogOf(GO_FOLDER),
        notices: await notifications(GO_FOLDER),
        states: [await stateOf(nodeContainer), await stateOf(goContainer)],
        trigger: trigger.length > 0,
      },
      {
        stopsInTime: true,
        goFacts: {title: GO_TITLE, host: 'Dev Container: Go'},
        goVolumes: 1,
        title: GO_TITLE,
        host: 'Dev Container: Go',
        reloaded: 0,
        dialog: undefined,
        notices: [],
        states: ['running', 'running'],
        trigger: true,
      },
    );
    await closeWindow(NODE_FOLDER);
    await closeWindow(GO_FOLDER);
  });

  it('F-0808 AC-21, F-0106 AC-51 (c158-restricted): in a window in Restricted Mode the pick is followed by a modal warning with Continue and Cancel and no detail; Cancel and Escape leave the window, volumes and containers as they were, every pick asks again, and Continue reloads the window into the sample', async () => {
    const name = await restrictedWindow('c158-restricted');
    const volumes = await volumeNames();
    const containers = await containerIds();
    const windows = otherWindows();
    const asked: Array<{
      message: string;
      details: string;
      buttons: string[];
    }> = [];
    const left: unknown[] = [];
    async function pickedAndAsked(): Promise<void> {
      await startInWindow(name, COMMAND);
      await waitForQuickPick(name, 60_000);
      await chooseQuickPickRow(name, 'Node');
      const dialog = await waitForDialog(name, 60_000);
      asked.push({
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons].sort(),
      });
    }
    const restricted = await isTrusted(name);
    await pickedAndAsked();
    await answerDialog(name, 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 4000));
    left.push(await standingOf(name));
    await pickedAndAsked();
    await pressEscape(name);
    await new Promise(resolve => setTimeout(resolve, 4000));
    left.push(await standingOf(name));
    await pickedAndAsked();
    await answerDialog(name, 'Continue');
    await waitFor(
      'the window of the sample',
      () => windowNames().includes(NODE_FOLDER),
      60_000,
    );
    await connectedToContainer(NODE_FOLDER, 600_000);
    deepStrictEqual(
      {
        restricted,
        asked,
        left,
        title: await windowTitle(NODE_FOLDER),
        remote: (await windowState(NODE_FOLDER)).remoteName,
        volumes: await volumeNames(),
        containers: await containerIds(),
        windows: otherWindows().filter(each => !windows.includes(each)),
      },
      {
        restricted: false,
        asked: [1, 2, 3].map(() => ({
          message: '',
          details: QUESTION,
          buttons: ['Cancel', 'Continue'],
        })),
        left: [volumes, volumes].map(each => ({
          dialog: undefined,
          pick: undefined,
          notices: [],
          folders: 1,
          volumes: each,
          containers,
          windows,
        })),
        title: NODE_TITLE,
        remote: 'dev-container',
        volumes,
        containers,
        windows: [],
      },
    );
    await closeWindow(NODE_FOLDER);
  });

  it('F-0808 AC-20 (c158-volume-names): a volume of another name that only carries the sample’s address is left alone while the hash-named volume is created and cloned into and mounted at /workspaces, and a hash-named volume without labels is reused with its contents and nothing is cloned again', async () => {
    const decoy = runScopedName('c158-decoy');
    const scratch = runScopedName('c158-scratch');
    await wipeNode(decoy, scratch);
    await docker(
      'volume',
      'create',
      '--label',
      `vsch.local.repository=${NODE_URL}`,
      decoy,
    );
    const decoyLabels = await labelsOf(decoy);
    await pickedNode('c158-names-a');
    await new Promise(resolve => setTimeout(resolve, 3000));
    const [container = ''] = await containersWith(
      `vsch.local.repository.volume=${NODE_VOLUME}`,
    );
    const created = {
      decoy: [
        await labelsOf(decoy),
        await docker(
          'run',
          '--rm',
          '--volume',
          `${decoy}:/w`,
          'alpine:3.20',
          'ls',
          '-A',
          '/w',
        ),
      ],
      hash: await labelsOf(NODE_VOLUME),
      cloned: (await filesOf(NODE_VOLUME)).split('\n').length,
      mounted: (await mountsOf(container))
        .split('\n')
        .filter(line => line.startsWith('/workspaces '))
        .map(line => line.split(' ')[1]),
    };
    await closeWindow(NODE_FOLDER);
    await docker('volume', 'create', scratch);
    await copied(NODE_VOLUME, scratch);
    await wipeNode(decoy);
    await docker('volume', 'create', NODE_VOLUME);
    await copied(scratch, NODE_VOLUME);
    const files = await filesOf(NODE_VOLUME);
    await pickedNode('c158-names-b');
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      {
        decoyLabels,
        created,
        reused: {
          labels: await labelsOf(NODE_VOLUME),
          files: (await filesOf(NODE_VOLUME)) === files,
          volumes: (
            await docker(
              'volume',
              'ls',
              '-q',
              '--filter',
              `name=${NODE_FOLDER}-`,
            )
          ).split('\n'),
        },
      },
      {
        decoyLabels: `{"vsch.local.repository":"${NODE_URL}"}`,
        created: {
          decoy: [`{"vsch.local.repository":"${NODE_URL}"}`, ''],
          hash: `{"vsch.local.repository":"${NODE_URL}","vsch.local.repository.unique":"true"}`,
          cloned: 3,
          mounted: [NODE_VOLUME],
        },
        reused: {labels: 'null', files: true, volumes: [NODE_VOLUME]},
      },
    );
    await closeWindow(NODE_FOLDER);
    await wipeNode(decoy, scratch);
  });

  it('F-0808 AC-23 (c158-volume-race): the pick follows the volumes as they are when it is made: a volume removed while the picker was open is created again with its name and labels and cloned, and an empty volume of the hash name created meanwhile is reused with no second volume and cloned into', async () => {
    await wipeNode();
    await pickedNode('c158-race-a');
    await closeWindow(NODE_FOLDER);
    const removed = await pickedNode('c158-race-b', () => wipeNode());
    await new Promise(resolve => setTimeout(resolve, 3000));
    const recreated = {
      labels: await labelsOf(NODE_VOLUME),
      cloned: (await filesOf(NODE_VOLUME)).split('\n').length,
    };
    await closeWindow(NODE_FOLDER);
    await wipeNode();
    const empty = await pickedNode('c158-race-c', async () => {
      await docker('volume', 'create', NODE_VOLUME);
    });
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      {
        recreated,
        reused: {
          labels: await labelsOf(NODE_VOLUME),
          cloned: (await filesOf(NODE_VOLUME)).split('\n').length,
          volumes: (
            await docker(
              'volume',
              'ls',
              '-q',
              '--filter',
              `name=${NODE_FOLDER}-`,
            )
          ).split('\n'),
        },
        seen: [removed.seen.dialogs, empty.seen.dialogs],
      },
      {
        recreated: {
          labels: `{"vsch.local.repository":"${NODE_URL}","vsch.local.repository.unique":"true"}`,
          cloned: 3,
        },
        reused: {labels: 'null', cloned: 3, volumes: [NODE_VOLUME]},
        seen: [[], []],
      },
    );
    await closeWindow(NODE_FOLDER);
    await wipeNode();
  });

  after(async () => {
    await removeClone(NODE_URL);
    await removeClone(GO_URL);
  });
});
