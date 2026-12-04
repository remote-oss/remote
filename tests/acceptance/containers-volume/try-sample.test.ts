/**
 * @fileoverview Try a Dev Container Sample (card containers-158, part B's first rows): the palette command, the picker
 * of the eight samples, and the question a window in Restricted Mode is asked before anything is cloned. Rows are
 * prefixed `c158-`. The rows that clone wait for the sample repositories, which a local git server serves.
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
  inWindow,
  isTrusted,
  windowNames,
  startInWindow,
  variable,
  waitFor,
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
  links: string[];
  dialogs: string[];
}

/** Samples window `name` every 80 ms until the returned function is called, which gives what it saw, each kind sorted. */
function sampledWindow(name: string): () => Promise<Sampled> {
  const titles = new Set<string>();
  const hosts = new Set<string>();
  const messages = new Set<string>();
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
async function pickedNode(label: string): Promise<{
  trigger: string;
  before: string[];
  seen: Sampled;
}> {
  const trigger = await restrictedWindow(label);
  await trusted(trigger);
  const before = windowNames();
  await startInWindow(trigger, COMMAND);
  await waitForQuickPick(trigger, 60_000);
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

describe('Try a Dev Container Sample (card containers-158)', function () {
  this.timeout(600_000);

  before(async () => {
    await removeClone(NODE_URL);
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

  it('F-0808 AC-21 (c158-restricted-part): in a window in Restricted Mode the pick is followed by a modal warning with Continue and Cancel and no detail, Cancel leaves the window, volumes and containers as they were, and the next pick asks again', async () => {
    const name = await restrictedWindow('c158-restricted');
    const volumes = await volumeNames();
    const containers = await containerIds();
    const windows = otherWindows();
    const asked: Array<{
      message: string;
      details: string;
      buttons: string[];
    }> = [];
    try {
      const restricted = await isTrusted(name);
      for (let round = 0; round < 2; round += 1) {
        await startInWindow(name, COMMAND);
        await waitForQuickPick(name, 60_000);
        await chooseQuickPickRow(name, 'Go');
        const dialog = await waitForDialog(name, 60_000);
        asked.push({
          message: dialog.message,
          details: dialog.details,
          buttons: [...dialog.buttons].sort(),
        });
        await answerDialog(name, 'Cancel');
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
      deepStrictEqual(
        [
          restricted,
          asked,
          await dialogOf(name),
          await quickPickOf(name),
          await notifications(name),
          (await windowState(name)).folders.length,
          await volumeNames(),
          await containerIds(),
          otherWindows(),
        ],
        [
          false,
          [
            {message: '', details: QUESTION, buttons: ['Cancel', 'Continue']},
            {message: '', details: QUESTION, buttons: ['Cancel', 'Continue']},
          ],
          undefined,
          undefined,
          [],
          1,
          volumes,
          containers,
          windows,
        ],
      );
    } finally {
      await pressEscape(name).catch(() => undefined);
    }
  });
  it('F-0808 AC-2, AC-12, AC-14 (c158-connect): picking a sample in a trusted window asks no question and reloads that same window, which shows Opening Remote... and the Cloning Repository stage, the only stage it names, under its link to the log, then connects under the sample’s name in a volume named by the hash of its address and labelled with it, with one dev container', async () => {
    const {before, seen} = await pickedNode('c158-connect');
    await new Promise(resolve => setTimeout(resolve, 3000));
    const volumes = await clonedVolumes(NODE_URL);
    const volume = String(volumes[0]?.split(' ')[0]);
    const hash = createHash('sha256').update(NODE_URL).digest('hex');
    deepStrictEqual(
      {
        seen,
        windows: windowNames().filter(each => !before.includes(each)),
        volumes,
        containers: (
          await containersWith(`vsch.local.repository.volume=${volume}`)
        ).length,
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
          links: [LOG_LINK],
          dialogs: [],
        },
        windows: [NODE_FOLDER],
        volumes: [`${NODE_FOLDER}-${hash} true`],
        containers: 1,
        title: NODE_TITLE,
        notices: [],
        header: true,
      },
    );
    await closeWindow(NODE_FOLDER);
  });

  it('F-0808 AC-6, AC-22 (c158-again): picking the sample again from a fresh window, with its container stopped, asks nothing, creates no volume and clones nothing, restarts the same container, and the window shows the sample’s full title from its first moment', async () => {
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
          titles: seen.titles,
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
          titles: [NODE_TITLE],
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

  after(async () => {
    await removeClone(NODE_URL);
  });
});
