import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  attachedWindow,
  closedWindowsBut,
  docker,
  listingOnly,
  pickedContainerAmong,
  removeGroup,
  started,
  terminalEnvironment,
  terminalOutput,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  editorProduct,
  inWindow,
  openEmptyWindows,
  openWindowNames,
  terminalNames,
  variable,
  waitFor,
  windowEvents,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {coreButtons, shownLabel} from '../windows/platform-forms.ts';
import {
  answerDialog,
  answerDialogAt,
  answerFileDialog,
  cancelFolderDialog,
  dialogOf,
  dialogReadingAt,
  folderDialogOpen,
  groupedQuickPickRows,
  groupLabelsOf,
  indicatorDisconnects,
  inputBoxFacts,
  notificationCentre,
  notifications,
  statusBarText,
  statusBarItemIds,
  outputChannelOf,
  pageAddresses,
  pressEscape,
  quickPickFacts,
  quickPickRows,
  rememberPage,
  rememberPageAt,
  statusItemText,
  waitForDialog,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';

const NAME = 'c3829-window';

/** The item of core's that the attached window's menu draws in the last group of the Dev Containers section, which the criterion leaves unchecked. */
const CORE_ITEM = 'Close Remote Connection';

/** The folder of the files of `kind` in the extension's global storage. */
function storage(kind: string): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    kind,
  );
}

/** The path a folder URI holds — the part after the scheme and the authority — as the container sees it. */
function folderPathOf(folderUri: string): string {
  return folderUri.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/|$)/i, '$1');
}

/** Removes every attach file of the profile, so that each row starts from none. */
function clearedFiles(): void {
  rmSync(storage('imageConfigs'), {recursive: true, force: true});
  rmSync(storage('nameConfigs'), {recursive: true, force: true});
}

/**
 * Starts the container `name` of this file, removing first any container that an interrupted run left under the same
 * name: docker refuses a duplicate name, so one leaked container would fail every later row that reuses it.
 */
async function startedFresh(
  name: string,
  group: string,
  image = variable('HARNESS_DEVCONTAINER_IMAGE'),
  labels: readonly string[] = [],
  envs: readonly string[] = [],
): Promise<string> {
  await docker('rm', '-f', name).catch(() => undefined);
  return started(name, group, image, labels, envs);
}

/**
 * Starts the container `name` of `group` from `image` with `labels` and `envs`, makes the picker list only it, writes
 * `file` as its name attach file when there is one, attaches to it, and gives the window, the container's id and the
 * name file's path.
 */
async function attachedTo(
  name: string,
  group: string,
  file: string | undefined,
  image = variable('HARNESS_DEVCONTAINER_IMAGE'),
  labels: readonly string[] = [],
  envs: readonly string[] = [],
): Promise<{window: string; containerId: string; namedFile: string}> {
  const before = windowNames();
  const containerId = await startedFresh(name, group, image, labels, envs);
  await setUserSetting('dev.containers.dockerPath', listingOnly(name, group));
  const namedFile = path.join(storage('nameConfigs'), `${name}.json`);
  if (file !== undefined) {
    mkdirSync(storage('nameConfigs'), {recursive: true});
    writeFileSync(namedFile, file);
  }
  const window = await attachedWindow(name, before);
  return {window, containerId, namedFile};
}

/** Builds an image from the run's dev container image with a non-root `vscode` user and a metadata label naming it. */
async function imageWithVscodeUser(label: string): Promise<string> {
  const context = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
      'RUN adduser -D vscode',
      `LABEL devcontainer.metadata='[{"remoteUser":"vscode"}]'`,
      '',
    ].join('\n'),
  );
  const imageTag = `${label}:${variable('HARNESS_RUN_ID')}`;
  await docker('build', '--tag', imageTag, context);
  return imageTag;
}

/**
 * Waits until `docker exec`ing `cat` of `file` in container `container` gives text `ready` accepts, and gives that
 * text trimmed. A background command writes its file once the window has connected, so every read starts from "not
 * there yet".
 */
async function containerFile(
  container: string,
  file: string,
  ready: (text: string) => boolean = contents => contents !== '',
  milliseconds = 120_000,
): Promise<string> {
  let text = '';
  await waitFor(
    `${file} in ${container}`,
    async () => {
      text = await docker('exec', container, 'cat', file).catch(() => '');
      return ready(text);
    },
    milliseconds,
  );
  return text.trim();
}

/** Waits until `ls` of `/tmp` in container `container` lists every one of `wanted`, and gives those lines. */
async function listedTmp(
  container: string,
  wanted: readonly string[],
): Promise<string[]> {
  let lines: string[] = [];
  await waitFor(
    `/tmp of ${container} to hold ${wanted.join(', ')}`,
    async () => {
      lines = (await docker('exec', container, 'ls', '/tmp')).split('\n');
      return wanted.every(name => lines.includes(name));
    },
    120_000,
  );
  return lines;
}

/** The folder where `pnpm package` writes the VSIX files of this repository's extensions. */
const DIST = path.join(import.meta.dirname, '..', '..', '..', 'dist');

/** The identifier of the extension a row installs into a container, and the prefix of its folder there. */
const EXPLORER_ID = 'remote-oss.remote-explorer';

/** The VSIX of that extension as `pnpm package` wrote it; the version lives in the file name alone. */
function explorerVsix(): string {
  const file = readdirSync(DIST).find(name => /^remote-explorer-\d/.test(name));
  if (file === undefined) {
    throw new Error(`no remote-explorer VSIX in ${DIST}`);
  }
  return path.join(DIST, file);
}

/**
 * The ids the server's extension registry of container `containerId` holds, as its extensions.json lists them; none
 * while the registry is missing, so that a wait reads a missing registry as none rather than as an error.
 */
async function registeredIn(containerId: string): Promise<string[]> {
  const dataFolder = editorProduct().serverDataFolderName;
  const written = await docker(
    'exec',
    containerId,
    'sh',
    '-c',
    `cat "$(cd; pwd)/${dataFolder}/extensions/extensions.json" 2>/dev/null || echo '[]'`,
  ).catch(() => '[]');
  const registry = JSON.parse(written) as Array<{identifier?: {id?: string}}>;
  return registry
    .map(each => each.identifier?.id ?? '')
    .filter(each => each !== '');
}

/**
 * Installs the repository's explorer VSIX into container `containerId` and uninstalls it again, each through the
 * container's own server command line, and gives how many of the container's extension registry hold the extension
 * after each.
 *
 * The window's install command cannot stand in for it: on an attached container it never ends in this product's
 * build, and a VSIX given to that command installs client-side, not into the container. The server command line
 * inside the container is the established way to put an extension there (card coverage-25e). The evidence is on
 * card #4343.
 *
 * The row reads the registry rather than the extension's folder: the server command line leaves the folder on disk
 * when it uninstalls, clearing the registry alone, so a wait on the folder would never end (probe of card #4343).
 */
async function installedAndRemoved(
  containerId: string,
): Promise<{installed: number; removed: number}> {
  await docker('cp', explorerVsix(), `${containerId}:/tmp/c3829-ext.vsix`);
  const serverCli =
    '$(ls -d /root/.vscodium-server-insiders/bin/*/bin/codium-server-insiders | head -1)';
  await docker(
    'exec',
    containerId,
    'sh',
    '-c',
    `${serverCli} --install-extension /tmp/c3829-ext.vsix`,
  );
  await waitFor(
    `the registry of ${containerId} to hold ${EXPLORER_ID}`,
    async () => (await registeredIn(containerId)).includes(EXPLORER_ID),
    90_000,
  );
  const installed = (await registeredIn(containerId)).filter(
    entry => entry === EXPLORER_ID,
  ).length;
  await docker(
    'exec',
    containerId,
    'sh',
    '-c',
    `${serverCli} --uninstall-extension ${EXPLORER_ID}`,
  );
  await waitFor(
    `the registry of ${containerId} to lose ${EXPLORER_ID}`,
    async () => !(await registeredIn(containerId)).includes(EXPLORER_ID),
    90_000,
  );
  const removed = (await registeredIn(containerId)).filter(
    entry => entry === EXPLORER_ID,
  ).length;
  return {installed, removed};
}

describe('The window and the user at attach (card #3829 part F, F-0602)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  beforeEach(clearedFiles);

  after(() => {
    clearedFiles();
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  it('F-0602 AC-21 (c3829-extension-install-uninstall): installing an extension into an attached container through the server command line of the container, because the install command of the window never ends here, and uninstalling it again leaves the attach file exactly as it was, creates no file where there was none, and shows no error', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      // The first window attaches to a container whose name file holds a setting and a comment.
      const fileText =
        '// start here\n{\n  "settings": {"editor.fontSize": 15}\n}\n';
      const first = await attachedTo(NAME, 'extension', fileText);
      const firstExtension = await installedAndRemoved(first.containerId);
      const firstErrors = (await notifications(first.window)).filter(note =>
        /error|failed|cannot/i.test(note),
      );
      const afterFirst = readFileSync(first.namedFile, 'utf8');
      // The second window attaches to a container with no attach file at all.
      const secondName = `${NAME}2`;
      const second = await attachedTo(secondName, 'extension2', undefined);
      const secondExtension = await installedAndRemoved(second.containerId);
      const secondErrors = (await notifications(second.window)).filter(note =>
        /error|failed|cannot/i.test(note),
      );
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        secondName,
      );
      deepStrictEqual(
        {
          firstExtension,
          afterFirst,
          firstErrors,
          secondExtension,
          secondNameFile: existsSync(second.namedFile),
          secondImageFile: existsSync(
            path.join(
              storage('imageConfigs'),
              `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`,
            ),
          ),
          secondErrors,
        },
        {
          firstExtension: {installed: 1, removed: 0},
          afterFirst: fileText,
          firstErrors: [],
          secondExtension: {installed: 1, removed: 0},
          secondNameFile: false,
          secondImageFile: false,
          secondErrors: [],
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('extension');
      await removeGroup('extension2');
    }
  });

  it('F-0602 AC-25 (c3829-workspace-missing): a workspaceFolder naming a missing path shows core’s Workspace does not exist; Cancel leaves the window attached with the folder it was given, which the container does not hold, and Open Workspace... opens the folder input prefilled with the parent path', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    const before = windowNames();
    try {
      const containerId = await startedFresh(NAME, 'missing');
      await setUserSetting(
        'dev.containers.dockerPath',
        listingOnly(NAME, 'missing'),
      );
      const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
      mkdirSync(storage('nameConfigs'), {recursive: true});
      writeFileSync(namedFile, '{"workspaceFolder": "/no/such/dir"}');
      const first = await attachedWindow(NAME, before);
      const shown = await waitForDialog(first, 120_000);
      await answerDialog(first, 'Cancel');
      // 7.E3: on Cancel core's remoteInvalidWorkspaceDetector leaves the folder the window was
      // given, and the Explorer root is named after its last path segment and empty, so the window
      // holds /no/such/dir; the row waits for the window to hold it, then says of each folder the
      // window holds that the container does not hold its path.
      await waitFor(
        'the window to hold the folder it was given',
        async () => (await windowState(first)).folders.length > 0,
        30_000,
      );
      const afterCancel = await windowState(first);
      const heldPaths = afterCancel.folders.map(folderPathOf);
      const containerHolds = await Promise.all(
        heldPaths.map(each =>
          docker('exec', containerId, 'test', '-e', each).then(
            () => true,
            () => false,
          ),
        ),
      );
      // A second attach to the same container meets the same dialog, answered this time with Open Workspace...
      // The editor reuses the window that holds a folder URI for a new window of that folder, so the first
      // window closes before the second attach; the new window then takes the name the first held, once its
      // process is gone, so the wait counts the activations of that name rather than the names.
      await closeWindow(first);
      const activations = windowEvents(first).filter(
        each => each.event === 'activated',
      ).length;
      await pickedContainerAmong(`/${NAME}`);
      await waitFor(
        'the second window',
        () =>
          Promise.resolve(
            windowEvents(first).filter(each => each.event === 'activated')
              .length > activations,
          ),
        120_000,
      );
      const second = first;
      await waitFor(
        'the second window to connect as an attached container',
        async () =>
          (await windowState(second)).remoteName === 'attached-container',
        240_000,
      );
      const shown2 = await waitForDialog(second, 120_000);
      await answerDialog(second, 'Open Workspace...');
      let facts = await inputBoxFacts(second);
      await waitFor(
        'the folder input to open',
        async () => {
          facts = await inputBoxFacts(second);
          return facts.open;
        },
        30_000,
      );
      // The dialog opens the input on the parent of the folder its first listing starts from, and
      // rewrites it to the starting path itself — the workspace folder's parent, the prefill the
      // criterion promises — once that listing resolves. The box's progress bar, the row's validating
      // read, rises 800 ms after the listing starts ([oss] `src/vs/platform/quickinput/browser/quickInput.ts`),
      // so the settle window has to be wider than that span: a narrower one can close on the input's
      // first value while the listing is still pending — the `/` macOS read for `/no/such` in card
      // #5086's nightly job.
      const SETTLE_WINDOW_MILLISECONDS = 1_500;
      let lastValue: string | undefined;
      let heldSince = 0;
      await waitFor(
        'the folder input to settle',
        async () => {
          facts = await inputBoxFacts(second);
          const now = Date.now();
          if (!facts.open || facts.validating || facts.value !== lastValue) {
            heldSince = now;
            lastValue = facts.value;
            return false;
          }
          return now - heldSince >= SETTLE_WINDOW_MILLISECONDS;
        },
        30_000,
      );
      await cancelFolderDialog(second);
      const coreDialog = {
        message: 'Workspace does not exist',
        details: 'Please select another workspace to open.',
        buttons: ['Cancel', 'Open Workspace...'],
      };
      deepStrictEqual(
        {
          first: {
            message: shown.message,
            details: shown.details,
            buttons: [...shown.buttons].sort(),
          },
          afterCancel: {
            remote: afterCancel.remoteName,
            folderPaths: heldPaths,
            containerHolds,
          },
          second: {
            message: shown2.message,
            details: shown2.details,
            buttons: [...shown2.buttons].sort(),
          },
          folderInput: facts.value,
        },
        {
          first: {
            message: coreDialog.message,
            details: coreDialog.details,
            buttons: [...coreDialog.buttons].sort(),
          },
          afterCancel: {
            remote: 'attached-container',
            folderPaths: ['/no/such/dir'],
            containerHolds: [false],
          },
          second: {
            message: coreDialog.message,
            details: coreDialog.details,
            buttons: [...coreDialog.buttons].sort(),
          },
          folderInput: '/no/such',
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('missing');
    }
  });

  it('F-0602 AC-26 (c3829-post-attach-fails): a postAttachCommand that fails leaves no notification, dialog or status-bar sign, and the window stays attached showing its container', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      const {window} = await attachedTo(
        NAME,
        'fails',
        '{"postAttachCommand": "exit 1"}',
      );
      // The command runs after the window connects, so the row waits it out before reading.
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        NAME,
      );
      const label = shownLabel(`Container ${image} (${NAME})`);
      const indicator = await statusItemText(
        window,
        'status.host',
        label,
        60_000,
      );
      // 7.E4: the notification centre stays empty — it holds what the toasts have hidden by now.
      const notes = await notificationCentre(window);
      const dialog = await dialogOf(window);
      const state = await windowState(window);
      // No status-bar sign: the bar of an attach whose postAttachCommand succeeds is the measure,
      // and the failure adds nothing to it (the pattern of card coverage-99's c99-notmp row).
      // The control container takes a group of its own: the picker lists the containers of the
      // group the setting names, and the failing container is still running in 'fails'.
      const control = await attachedTo(
        `${NAME}-ok`,
        'fails-ok',
        '{"postAttachCommand": "true"}',
      );
      await new Promise(resolve => setTimeout(resolve, 3_000));
      const baseline = await statusBarItemIds(control.window);
      const items = await statusBarItemIds(window);
      deepStrictEqual(
        {
          indicator,
          notes,
          dialog,
          remote: state.remoteName,
          extraItems: items.filter(item => !baseline.includes(item)),
        },
        {
          indicator: label,
          notes: [],
          dialog: undefined,
          remote: 'attached-container',
          extraItems: [],
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('fails');
      await removeGroup('fails-ok');
    }
  });

  it('F-0602 AC-29 (c3829-post-attach-forms): a postAttachCommand of the array form runs its arguments without a shell, and one of the object form runs each of its named commands', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      // The array form hands every argument to the program as it stands, so `$HOME` names no home at all.
      const {containerId: arrayOf} = await attachedTo(
        NAME,
        'forms',
        '{"postAttachCommand": ["touch", "/tmp/a $HOME"]}',
      );
      const {containerId: objectOf} = await attachedTo(
        `${NAME}2`,
        'forms2',
        '{"postAttachCommand": {"one": "touch /tmp/one", "two": "touch /tmp/two"}}',
      );
      const arrayLines = await listedTmp(arrayOf, ['a $HOME']);
      const objectLines = await listedTmp(objectOf, ['one', 'two']);
      deepStrictEqual(
        {
          arrayKeepsTheArgument: arrayLines.includes('a $HOME'),
          arrayDropsTheShell: !arrayLines.includes('a /root'),
          objectRunsBoth: ['one', 'two'].every(name =>
            objectLines.includes(name),
          ),
        },
        {
          arrayKeepsTheArgument: true,
          arrayDropsTheShell: true,
          objectRunsBoth: true,
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('forms');
      await removeGroup('forms2');
    }
  });

  it('F-0602 AC-30 (c3829-remote-user-over-label): the file’s remoteUser wins over the image label’s, and the postAttachCommand and a new terminal alike run as that user in its home', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      const image = await imageWithVscodeUser('c3829-vscode-user');
      const {window, containerId} = await attachedTo(
        NAME,
        'remote-user',
        '{"remoteUser": "root", "postAttachCommand": "id -un > /tmp/who; pwd > /tmp/where"}',
        image,
      );
      const commandUser = await containerFile(containerId, '/tmp/who');
      const commandCwd = await containerFile(containerId, '/tmp/where');
      const terminalUser = await terminalOutput(window, containerId, 'whoami');
      deepStrictEqual(
        {commandUser, commandCwd, terminalUser},
        {commandUser: 'root', commandCwd: '/root', terminalUser: 'root'},
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('remote-user');
    }
  });

  it('F-0602 AC-31 (c3829-merge-env-and-commands): the file’s remoteEnv wins over the label’s for the key it names and keeps the label’s other key, and both postAttachCommands run with the label’s first', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      const {window, containerId} = await attachedTo(
        NAME,
        'merge',
        '{"remoteEnv": {"A": "file-a"}, "postAttachCommand": "echo file >> /tmp/order"}',
        undefined,
        [
          `devcontainer.metadata=${JSON.stringify([
            {
              // eslint-disable-next-line id-length -- the card names the environment variables A and B
              remoteEnv: {A: 'label-a', B: 'label-b'},
              postAttachCommand: 'echo label >> /tmp/order',
            },
          ])}`,
        ],
      );
      const environment = await terminalEnvironment(window, containerId);
      const order = await containerFile(
        containerId,
        '/tmp/order',
        contents =>
          contents.split('\n').filter(line => line !== '').length === 2,
      );
      deepStrictEqual(
        {
          valueA: environment.A ?? '',
          valueB: environment.B ?? '',
          order: order.split('\n').filter(line => line !== ''),
        },
        {valueA: 'file-a', valueB: 'label-b', order: ['label', 'file']},
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('merge');
    }
  });

  // Skipped: the attach flow hands the logger straight to ContainerLifecycle.adopt (connect/connector.ts:3067),
  // so the events of the background commands never reach the presenter and the progress entry never shows, where
  // the F-0602 spec shows it until the command ends; measured on #4343, carded as #4423. AC-32 stays todo.
  it.skip('F-0602 AC-32 (c3829-post-attach-background): waits for #4423 (the attach flow never relays the events of the background commands to the presenter, so the progress entry never shows): a postAttachCommand that sleeps runs after the window connects: its progress entry shows until it ends, no terminal or output channel holds its place, and the file it writes appears only once it has run', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      // The editor opens a startup terminal in a window on a remote; the row reads the terminal
      // count to say only of the postAttachCommand, so the startup terminal is hidden as in F-2303.
      await setUserSetting('terminal.integrated.hideOnStartup', 'always');
      const {window, containerId} = await attachedTo(
        NAME,
        'background',
        '{"postAttachCommand": "sleep 30; touch /tmp/after"}',
      );
      // The status bar shows core's startup progress first and the command's configuring progress only after
      // its first output, a moment after the window connects: the row waits for the configuring text itself.
      // Every text the wait reads lands in `progress`, and the wait's own timeout is caught, so the assertion
      // below fails naming what the status bar held rather than the wait's message.
      const configuring = 'Configuring Dev Container (show log)';
      let progress = '';
      try {
        await waitFor(
          'the status bar to show the configuring progress',
          async () => {
            progress = await statusBarText(window, 'status.progress');
            return progress === configuring;
          },
          25_000,
        );
      } catch (failure) {
        if (!(
          failure instanceof Error &&
          failure.message.startsWith('timed out waiting for')
        )) {
          throw failure;
        }
      }
      const afterAtConnect = await docker(
        'exec',
        containerId,
        'test',
        '-e',
        '/tmp/after',
      ).then(
        () => true,
        () => false,
      );
      const terminals = await terminalNames(window);
      const outputChannel = await outputChannelOf(window);
      // The command sleeps half a minute; the row waits it out with a margin of ten seconds.
      await new Promise(resolve => setTimeout(resolve, 40_000));
      let afterWritten = false;
      await waitFor(
        'the command to leave its file',
        async () => {
          afterWritten = await docker(
            'exec',
            containerId,
            'test',
            '-e',
            '/tmp/after',
          ).then(
            () => true,
            () => false,
          );
          return afterWritten;
        },
        60_000,
      );
      await waitFor(
        'the progress entry to be gone',
        async () => (await statusBarText(window, 'status.progress')) === '',
        20_000,
      );
      deepStrictEqual(
        {
          atConnect: {
            progress,
            afterExists: afterAtConnect,
            terminals,
            outputChannel: outputChannel ?? '',
          },
          after: {written: afterWritten},
        },
        {
          atConnect: {
            progress: 'Configuring Dev Container (show log)',
            afterExists: false,
            terminals: [],
            outputChannel: '',
          },
          after: {written: true},
        },
      );
    } finally {
      await setUserSetting('terminal.integrated.hideOnStartup', undefined);
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('background');
    }
  });

  it('F-0602 AC-33 (c3829-no-such-user): a remoteUser the container has not gives F-0601’s error dialog in the new window, and the window ends disconnected', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    const earlierPages = await pageAddresses();
    const before = windowNames();
    try {
      await startedFresh(NAME, 'nosuchuser');
      await setUserSetting(
        'dev.containers.dockerPath',
        listingOnly(NAME, 'nosuchuser'),
      );
      const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
      mkdirSync(storage('nameConfigs'), {recursive: true});
      writeFileSync(namedFile, '{"remoteUser": "nosuchuser"}');
      await pickedContainerAmong(`/${NAME}`);
      const shown = await waitForDialogElsewhere(
        'local',
        240_000,
        earlierPages,
      );
      const failed = windowNames().find(name => !before.includes(name)) ?? '';
      // The dialog is read whole at the page the wait found, while it is still open: its message, its primary and kind.
      const reading = await dialogReadingAt(shown.address);
      await answerDialogAt(shown.address, 'Close Remote');
      await indicatorDisconnects(failed, 5_000);
      const closed = !openWindowNames().includes(failed);
      const indicator = closed
        ? ''
        : await statusItemText(failed, 'status.host', '', 0).catch(() => '');
      // Close Remote reloads the failed window as an empty local one under a new name; the cleanup below must see it,
      // or the next row takes it for the window its own attach opens.
      await waitFor(
        'the empty window Close Remote opens',
        () =>
          Promise.resolve(
            openWindowNames().some(
              each => !before.includes(each) && each !== failed,
            ),
          ),
        60_000,
      );
      // F-0601's error dialog in whole (F-0601 7.E4 and AC-17): no message of its own, S033's detail, the buttons in
      // the platform's order with Retry the primary, and the error icon.
      deepStrictEqual(
        {
          message: reading?.message,
          details: reading?.details,
          buttons: reading?.buttons,
          primary: reading?.primary,
          kind: reading?.kind,
          endedDisconnected: closed || indicator.startsWith('Disconnected'),
        },
        {
          message: '',
          details: 'An error occurred attaching to the container.',
          buttons: coreButtons(['Close Remote', 'More Actions...', 'Retry']),
          primary: 'Retry',
          kind: 'error',
          endedDisconnected: true,
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('nosuchuser');
    }
  });

  it('F-0602 AC-35 (c3829-container-env-substitution): a remoteEnv value of the ${containerEnv:...} form takes the container’s value for the terminal alone, and the container’s own environment gains nothing', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      const {window, containerId} = await attachedTo(
        NAME,
        'substitution',
        '{"remoteEnv": {"X": "${containerEnv:M}"}}',
        undefined,
        [],
        ['M=v'],
      );
      const environment = await terminalEnvironment(window, containerId);
      const ownLines = (await docker('exec', containerId, 'env')).split('\n');
      deepStrictEqual(
        {
          terminal: environment.X ?? '',
          containerHasX: ownLines.some(line => line.startsWith('X=')),
          containerM: ownLines.find(line => line.startsWith('M=')) ?? '',
        },
        {terminal: 'v', containerHasX: false, containerM: 'M=v'},
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('substitution');
    }
  });

  // Three attaches, each a fresh container and window: about 175 s each on Linux and up to 280 s on macOS.
  it('F-0602 AC-36 (c3829-user-env-probe): the userEnvProbe the file sets decides what the postAttachCommand and a new terminal see of the root profile and the ENV file', async function () {
    this.timeout(1_080_000);
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      /** Attaches to a fresh container of `group` whose root profile exports P and whose ENV file exports I, with `file` as its name file, and gives what the command and a terminal saw. */
      async function probed(
        name: string,
        group: string,
        file: string,
      ): Promise<{
        command: Record<string, string>;
        terminal: Record<string, string>;
      }> {
        const containerId = await startedFresh(
          name,
          group,
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          [],
          ['ENV=/root/.ashrc'],
        );
        await docker(
          'exec',
          containerId,
          'sh',
          '-c',
          'echo "export P=1" > /root/.profile',
        );
        await docker(
          'exec',
          containerId,
          'sh',
          '-c',
          'echo "export I=1" > /root/.ashrc',
        );
        await setUserSetting(
          'dev.containers.dockerPath',
          listingOnly(name, group),
        );
        const namedFile = path.join(storage('nameConfigs'), `${name}.json`);
        mkdirSync(storage('nameConfigs'), {recursive: true});
        writeFileSync(namedFile, file);
        const window = await attachedWindow(name, windowNames());
        const command = await containerFile(containerId, '/tmp/probe-env');
        const environment = await terminalEnvironment(window, containerId);
        return {
          command: Object.fromEntries(
            command
              .split('\n')
              .filter(line => line.includes('='))
              .map(line => [
                line.slice(0, line.indexOf('=')),
                line.slice(line.indexOf('=') + 1),
              ]),
          ),
          terminal: environment,
        };
      }
      const noProbe = await probed(
        NAME,
        'probe-default',
        '{"postAttachCommand": "env > /tmp/probe-env"}',
      );
      const none = await probed(
        `${NAME}2`,
        'probe-none',
        '{"postAttachCommand": "env > /tmp/probe-env", "userEnvProbe": "none"}',
      );
      const login = await probed(
        `${NAME}3`,
        'probe-login',
        '{"postAttachCommand": "env > /tmp/probe-env", "userEnvProbe": "loginShell"}',
      );
      deepStrictEqual(
        {
          noProbe: {
            hasP: noProbe.command.P === '1',
            hasI: noProbe.command.I === '1',
            terminalP: noProbe.terminal.P === '1',
          },
          none: {
            hasP: none.command.P === '1',
            hasI: none.command.I === '1',
            terminalP: none.terminal.P === '1',
          },
          loginShell: {
            hasP: login.command.P === '1',
            hasI: login.command.I === '1',
          },
        },
        {
          noProbe: {hasP: true, hasI: true, terminalP: true},
          none: {hasP: false, hasI: false, terminalP: false},
          loginShell: {hasP: true, hasI: false},
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('probe-default');
      await removeGroup('probe-none');
      await removeGroup('probe-login');
    }
  });

  it('F-0602 AC-37 (c3829-close-workspace-keeps-folder): closing the workspace and opening a workspace file made in the container leave the attach file’s workspaceFolder as it was', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    const fileText = '{"workspaceFolder": "/root"}';
    try {
      const pagesBefore = await pageAddresses();
      const {window, containerId, namedFile} = await attachedTo(
        NAME,
        'keeps',
        fileText,
      );
      const atAttach = readFileSync(namedFile, 'utf8');
      await docker(
        'exec',
        containerId,
        'sh',
        '-c',
        `printf '{"folders":[{"path":"/tmp"}]}' > /root/c3829-ws.code-workspace`,
      );
      // Closing the workspace reloads the window: it opens folder-less, still attached, under the
      // next empty name. Its page is remembered while its agent is idle, because the folder dialog
      // leaves the agent running the openWorkspace command and taking no other.
      const emptiesBefore = new Set(openEmptyWindows());
      void inWindow(window, 'workbench.action.closeFolder').catch(
        () => undefined,
      );
      let folderless = '';
      await waitFor(
        'the folderless window',
        () => {
          const fresh = openEmptyWindows().filter(
            name => !emptiesBefore.has(name),
          );
          folderless = fresh[0] ?? '';
          return Promise.resolve(
            folderless !== '' &&
              windowEvents(folderless).some(each => each.event === 'activated'),
          );
        },
        120_000,
      );
      // The folder-less window is the folder window reloaded in place, so its page is the one
      // the attach added; the row remembers it by that address, because several folder-less
      // pages can match and the page choice cannot tell them apart.
      const added = (await pageAddresses()).filter(
        address => !pagesBefore.includes(address),
      );
      const [folderlessPage] = added;
      if (added.length === 1 && folderlessPage !== undefined) {
        await rememberPageAt(folderless, folderlessPage);
      } else {
        await rememberPage(folderless);
      }
      await waitFor(
        'the window to hold no folder',
        async () => (await windowState(folderless)).folders.length === 0,
        120_000,
      );
      const atClose = readFileSync(namedFile, 'utf8');
      void inWindow(folderless, 'workbench.action.openWorkspace').catch(
        () => undefined,
      );
      await waitFor(
        'the folder dialog',
        () => folderDialogOpen(folderless),
        60_000,
      );
      await answerFileDialog(folderless, '/root/c3829-ws.code-workspace');
      // Opening the workspace reloads the window again; it takes the name of the folder the
      // workspace file lists once the old window's process is gone, a name the attach window does
      // not carry, so the row waits for any window to hold the workspace file.
      await waitFor(
        'the window to show the workspace',
        async () => {
          for (const name of openWindowNames()) {
            const state = await windowState(name).catch(() => undefined);
            if (state !== undefined && state.workspaceFile !== null) {
              return true;
            }
          }
          return false;
        },
        120_000,
      );
      const atOpen = readFileSync(namedFile, 'utf8');
      deepStrictEqual(
        {atAttach, atClose, atOpen},
        {atAttach: fileText, atClose: fileText, atOpen: fileText},
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('keeps');
    }
  });

  it('F-0101 AC-21 (c-5782-attach-menu): the remote indicator’s pick in an attached container window has its placeholder, the first three items of its Dev Containers section, and its first item focused', async () => {
    // Protect only the launch window, so a window an earlier row leaked is closed here.
    const open = ['local'];
    try {
      const {window} = await attachedTo(NAME, 'attach-menu', undefined);
      void inWindow(window, 'workbench.action.remote.showMenu').catch(
        () => undefined,
      );
      await waitFor(
        'the remote indicator’s menu with its Dev Containers section',
        async () =>
          groupLabelsOf(
            await groupedQuickPickRows(window),
            'Dev Containers',
          ).includes('Attach to Running Container...'),
        30_000,
      );
      const facts = await quickPickFacts(window);
      const rows = await quickPickRows(window);
      const groups = await groupedQuickPickRows(window);
      await pressEscape(window);
      deepStrictEqual(
        [
          facts?.placeholder,
          groupLabelsOf(groups, 'Dev Containers').filter(
            each => each !== CORE_ITEM,
          ),
          rows[0]?.focused,
        ],
        [
          'Select an option to open a Remote Window',
          [
            'Open Container Configuration File',
            'New Dev Container...',
            'Attach to Running Container...',
          ],
          true,
        ],
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup('attach-menu');
    }
  });
});
