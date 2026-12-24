import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  attachedWindow,
  attachedWindowOpening,
  attachFileNameOf as fileNameOf,
  attachStorage as storage,
  connectedWindow,
  closedWindowsBut,
  reopenedWindow,
  docker,
  machineSettingsOf,
  noticesOf,
  openedRemoteSettings,
  openFolderIn,
  pickedContainerAmong,
  previewOf,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {indicatorRows, ownMenuPartOf} from '../windows/authoring-support.ts';
import {engineSuffix} from '../windows/platform-forms.ts';
import {
  callCommand,
  devContainerFolder,
  inWindow,
  closeWindow,
  openWindowNames,
  recentlyOpenedIn,
  reloadWindow,
  reopenInContainer,
  containersLog,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  windowTitle,
  detailedQuickPickRows,
  chooseQuickPickRow,
  editorTabNames,
  editorTabs,
  pressEscape,
  paletteRows,
  pageText,
  problemsOf,
  quickPickFacts,
  quickPickOf,
  rememberPage,
  statusItem,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

const NAME = 'c3829-files';
const PICKER = 'remote-containers.openAttachDevContainerFile';
const NAMED = 'remote-containers.openAttachConfigByNameFile';

/** Removes every attach file of the profile, so that each row starts from none. */
function clearedFiles(): void {
  rmSync(storage('imageConfigs'), {recursive: true, force: true});
  rmSync(storage('nameConfigs'), {recursive: true, force: true});
}

/** The text of an attach file with its first-line comment taken off, so that it parses as JSON. */
function withoutComment(text: string): string {
  return text.replace('// start here', '');
}

/** The text of a file the extension makes: an opening brace, a line end of the client's platform, a closing brace. */
const NEW_FILE = process.platform === 'win32' ? '{\r\n}' : '{\n}';

/** The File > Open Recent entries of attached containers, as window `window` reads them: each entry's address and label. */
async function attachedEntries(window: string): Promise<string[]> {
  return (await recentlyOpenedIn(window))
    .filter(
      entry =>
        entry.remoteAuthority?.startsWith('attached-container+') === true,
    )
    .map(entry => `${entry.uri} ${entry.label ?? ''}`);
}

describe('Attach configuration files (card #3829, F-0602)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  beforeEach(clearedFiles);

  after(async () => {
    clearedFiles();
    await inWindow('local', 'workbench.action.closeAllEditors').catch(
      () => undefined,
    );
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  it('F-0602 AC-1, AC-22, AC-39, F-0812 AC-7 (c3829-attached-commands): an attached window lists the three commands, Open Container Configuration File opens the image file as a preview tab made as an opening brace and a closing brace, the named command opens a file of its own that is not a copy of it, and running it again leaves that file as it is', async () => {
    await started(NAME, 'files');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const open = openWindowNames();
    try {
      const attached = await attachedWindow(NAME, open);
      // The window is connected when its commands are listed: the extension registers them as it activates there.
      let listed: string[] = [];
      await waitFor(
        'the three commands to be listed',
        async () => {
          listed = (
            await paletteRows(attached, 'Container Configuration File')
          ).filter(label => label.startsWith('Dev Containers: '));
          return listed.length >= 3;
        },
        120_000,
      ).catch(() => undefined);
      await startInWindow(attached, 'remote-containers.openDevContainerFile');
      const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
      await previewOf(attached, fileNameOf(image));
      const imageText = readFileSync(imageFile, 'utf8');
      writeFileSync(imageFile, '{"workspaceFolder": "/tmp"}');
      await startInWindow(attached, NAMED);
      const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
      await previewOf(attached, `${NAME}.json`);
      const namedText = readFileSync(namedFile, 'utf8');
      writeFileSync(namedFile, '{"remoteUser": "root"}');
      await startInWindow(attached, NAMED);
      await new Promise(resolve => setTimeout(resolve, 5_000));
      deepStrictEqual(
        [
          listed,
          imageText,
          namedText,
          readFileSync(namedFile, 'utf8'),
          readFileSync(imageFile, 'utf8'),
        ],
        [
          [
            'Dev Containers: Open Attached Container Configuration File...',
            'Dev Containers: Open Container Configuration File',
            'Dev Containers: Open Named Container Configuration File',
          ],
          NEW_FILE,
          NEW_FILE,
          '{"remoteUser": "root"}',
          '{"workspaceFolder": "/tmp"}',
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0504 AC-8 (c-5769-menu-attach): the menu of a window attached to a running plain container has the three opening items in its Dev Containers group and Close Remote Connection last, and its status-bar text never says Dev Container', async () => {
    await started(NAME, 'files');
    const open = openWindowNames();
    try {
      const window = await attachedWindowOpening(NAME, open);
      await waitFor(
        'core’s welcome text for a window with no folder',
        async () => (await pageText(window)).includes('Connected to remote.'),
        60_000,
      );
      // The menu is read again for up to 40 s while it holds only core's item, so that a late contribution is told from none.
      let rows = await indicatorRows(window);
      for (let attempt = 0; attempt < 8 && rows.length <= 1; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        rows = await indicatorRows(window);
      }
      const host = (await statusItem(window, 'status.host')).text;
      // The Install section and the total are core's (remoteIndicator.ts:745-763, #5811).
      deepStrictEqual(
        {
          own: ownMenuPartOf(rows),
          last: rows.at(-1)?.label,
          wording: host.includes('Dev Container'),
        },
        {
          own: {
            group: [
              'Open Container Configuration File',
              'New Dev Container...',
              'Attach to Running Container...',
            ],
            elsewhere: [],
          },
          last: 'Close Remote Connection',
          wording: false,
        },
        JSON.stringify(rows),
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0504 AC-18 (c-5769-attach-recents): attaching to a running container with no folder adds no File > Open Recent entry, and opening /root in the attached window adds one', async () => {
    await started(NAME, 'files');
    const open = openWindowNames();
    try {
      const before = await attachedEntries('local');
      const window = await attachedWindowOpening(NAME, open);
      await waitFor(
        'core’s welcome text for a window with no folder',
        async () => (await pageText(window)).includes('Connected to remote.'),
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      const folderless = await attachedEntries('local');
      await openFolderIn(window, '/root');
      // The window reloads into another page, so the list is read from the local window, which stays.
      await waitFor(
        'an entry for the folder the attached window opened',
        async () =>
          (await attachedEntries('local')).filter(
            entry => !before.includes(entry),
          ).length > 0,
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      const after = await attachedEntries('local');
      deepStrictEqual(
        {
          folderless: folderless.filter(entry => !before.includes(entry)),
          gained: after.filter(entry => !before.includes(entry)).length,
        },
        {folderless: [], gained: 1},
        `after: ${JSON.stringify(after)}`,
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-3 (c3829-workspace-folder-title): with workspaceFolder /root in the applicable file the attached window opens /root and is titled root [Container image (name)] as the launch’s title shows it, and an attach again after the window is closed gives the same', async () => {
    await started(NAME, 'files');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    mkdirSync(storage('imageConfigs'), {recursive: true});
    writeFileSync(
      path.join(storage('imageConfigs'), fileNameOf(image)),
      '{"workspaceFolder": "/root"}',
    );
    const open = openWindowNames();
    // The launch's window.title setting puts the root name, which core makes `root [Container image (name)]`, in brackets.
    const titled = `[root [Container ${image} (${NAME})]]`;
    try {
      const reads: unknown[] = [];
      for (let attach = 0; attach < 2; attach += 1) {
        const window = await attachedWindowOpening(NAME, openWindowNames());
        await waitFor(
          'the title to name the folder /root',
          async () => (await windowTitle(window)).includes('[Container '),
          60_000,
        );
        reads.push([
          (await windowTitle(window)).slice(0, titled.length),
          (await windowState(window)).folders.map(
            folder => new URL(folder).pathname,
          ),
        ]);
        await closeWindow(window);
      }
      deepStrictEqual(reads, [
        [titled, ['/root']],
        [titled, ['/root']],
      ]);
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-4 (c3829-no-folder): with no attach file the attached window has no folder and shows core’s Connected to remote and Open Folder', async () => {
    await started(NAME, 'files');
    const open = openWindowNames();
    try {
      const window = await attachedWindowOpening(NAME, open);
      let text = '';
      await waitFor(
        'core’s welcome text for a window with no folder',
        async () => {
          text = await pageText(window);
          return text.includes('Connected to remote.');
        },
        60_000,
      );
      deepStrictEqual(
        [
          (await windowState(window)).folders,
          text.includes('Connected to remote.'),
          text.includes('Open Folder'),
        ],
        [[], true, true],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-17 (c3829-name-file-new-image): a file of the name applies in full to a container of another image with the same name, and no dialog or notice shows', async () => {
    const other = 'c3829-other-image:latest';
    await docker('tag', variable('HARNESS_DEVCONTAINER_IMAGE'), other);
    mkdirSync(storage('nameConfigs'), {recursive: true});
    writeFileSync(
      path.join(storage('nameConfigs'), `${NAME}.json`),
      '{"settings": {"editor.fontSize": 19}}',
    );
    const open = openWindowNames();
    try {
      const reads: unknown[] = [];
      for (const image of [variable('HARNESS_DEVCONTAINER_IMAGE'), other]) {
        await removeGroup('files');
        await started(NAME, 'files', image);
        const window = await attachedWindowOpening(NAME, openWindowNames());
        await waitFor(
          'the machine settings to hold the file’s settings',
          async () =>
            (await machineSettingsOf(NAME))?.['editor.fontSize'] === 19,
          120_000,
        );
        reads.push([
          await docker('inspect', '--format', '{{.Config.Image}}', NAME),
          (await machineSettingsOf(NAME))?.['editor.fontSize'],
          await noticesOf(window),
        ]);
        await closeWindow(window);
      }
      deepStrictEqual(reads, [
        [
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          19,
          {dialog: undefined, notices: []},
        ],
        [other, 19, {dialog: undefined, notices: []}],
      ]);
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
      await docker('rmi', other).catch(() => undefined);
    }
  });

  it('F-0602 AC-13, AC-15 (c3829-write-back): with a workspaceFolder in the attach file the window opens that folder; saving the remote machine settings copies them whole into the file and mirrors a removed key, and opening another folder replaces the file’s workspaceFolder and keeps its comment and its other keys', async () => {
    await started(NAME, 'files');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
    mkdirSync(storage('imageConfigs'), {recursive: true});
    writeFileSync(
      imageFile,
      '// start here\n{\n  "workspaceFolder": "/root",\n  "remoteUser": "root"\n}\n',
    );
    const open = openWindowNames();
    // The file is replaced by each save and by the folder write: it is never missing in between.
    let missing = 0;
    const watcher = setInterval(() => {
      if (!existsSync(imageFile)) {
        missing += 1;
      }
    }, 1);
    try {
      const attached = await attachedWindowOpening(NAME, open);
      await openedRemoteSettings(attached);
      await waitFor(
        'the title to name the folder /root',
        async () => (await windowTitle(attached)).includes('[root '),
        60_000,
      );
      function settingsOf(): unknown {
        return (
          JSON.parse(withoutComment(readFileSync(imageFile, 'utf8'))) as {
            settings?: unknown;
          }
        ).settings;
      }
      for (const text of [
        '{"editor.fontSize": 17, "editor.tabSize": 3}',
        '{"editor.fontSize": 17}',
      ]) {
        await inWindow(attached, 'editor.action.selectAll');
        await inWindow(attached, 'editor.action.insertSnippet', {
          snippet: text,
        });
        await inWindow(attached, 'workbench.action.files.save');
        await waitFor(
          `the file to hold ${text}`,
          () =>
            Promise.resolve(
              JSON.stringify(settingsOf()) === JSON.stringify(JSON.parse(text)),
            ),
          60_000,
        ).catch(async (failure: unknown) => {
          throw new Error(
            `${String(failure)}; the file holds ${JSON.stringify(readFileSync(imageFile, 'utf8'))}; the window's title is ${JSON.stringify(await windowTitle(attached).catch(String))}, its notices ${JSON.stringify(await noticesOf(attached).catch(String))}`,
          );
        });
      }
      await openFolderIn(attached, '/tmp');
      await waitFor(
        'the file to hold /tmp',
        () =>
          Promise.resolve(readFileSync(imageFile, 'utf8').includes('"/tmp"')),
        120_000,
      );
      clearInterval(watcher);
      await reopenedWindow(attached, open);
      const written = readFileSync(imageFile, 'utf8');
      deepStrictEqual(
        [
          written.startsWith('// start here'),
          JSON.parse(withoutComment(written)),
          missing,
        ],
        [
          true,
          {
            workspaceFolder: '/tmp',
            remoteUser: 'root',
            settings: {'editor.fontSize': 17},
          },
          0,
        ],
      );
    } finally {
      clearInterval(watcher);
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-45 (c4496-open-file-save): with the image file open in a tab after Open Container Configuration File, saving the remote machine settings writes them into that file on disk, and its tab is left with no unsaved changes', async () => {
    await started(NAME, 'files');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    // A folder of the row's own, so its window gets a name no earlier row's window has had.
    await docker('exec', NAME, 'mkdir', '-p', '/c4496-save');
    const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
    mkdirSync(storage('imageConfigs'), {recursive: true});
    writeFileSync(
      imageFile,
      '{"workspaceFolder": "/c4496-save", "remoteUser": "root"}',
    );
    const before = windowNames();
    const open = openWindowNames();
    try {
      const attached = await attachedWindow(NAME, before);
      await waitFor(
        'the title to name the folder /c4496-save',
        async () => (await windowTitle(attached)).includes('[c4496-save '),
        60_000,
      );
      await startInWindow(attached, 'remote-containers.openDevContainerFile');
      await previewOf(attached, fileNameOf(image));
      // Kept open, so the settings editor opens beside it rather than in its place.
      await inWindow(attached, 'workbench.action.keepEditor');
      await openedRemoteSettings(attached);
      await inWindow(attached, 'editor.action.selectAll');
      await inWindow(attached, 'editor.action.insertSnippet', {
        snippet: '{"editor.fontSize": 17}',
      });
      await inWindow(attached, 'workbench.action.files.save');
      function settingsOnDisk(): unknown {
        return (
          JSON.parse(readFileSync(imageFile, 'utf8')) as {settings?: unknown}
        ).settings;
      }
      // The write-back follows the save; the file on disk is read until it holds the settings, or for 30 s.
      await waitFor(
        'the image file on disk to hold the settings',
        () =>
          Promise.resolve(
            JSON.stringify(settingsOnDisk()) ===
              JSON.stringify({'editor.fontSize': 17}),
          ),
        30_000,
      ).catch(() => undefined);
      /** The tabs of the image file; a tab's label shows the file's name without its extension. */
      async function imageTabsShown(): Promise<
        Awaited<ReturnType<typeof editorTabs>>
      > {
        return (await editorTabs(attached)).filter(
          shown => shown.label === path.basename(fileNameOf(image), '.json'),
        );
      }
      // The page clears a tab's unsaved mark after the save has written the file, so the tabs are read until the mark
      // clears, or for 10 s.
      let imageTabs = await imageTabsShown();
      await waitFor(
        'the image file’s tab to show no unsaved changes',
        async () => {
          imageTabs = await imageTabsShown();
          return imageTabs.length > 0 && !imageTabs.some(shown => shown.dirty);
        },
        10_000,
      ).catch(() => undefined);
      // An unsaved image tab is reverted once read, so the window can close without a save question.
      if (imageTabs.some(shown => shown.dirty)) {
        await startInWindow(attached, 'remote-containers.openDevContainerFile');
        await inWindow(attached, 'workbench.action.files.revert');
      }
      deepStrictEqual(
        [
          JSON.parse(readFileSync(imageFile, 'utf8')),
          imageTabs.map(shown => shown.dirty),
        ],
        [
          {
            workspaceFolder: '/c4496-save',
            remoteUser: 'root',
            settings: {'editor.fontSize': 17},
          },
          [false],
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-13 (c3829-write-back-new): with no attach file opening a folder makes the image file with that workspaceFolder, and with a name file too it is the name file that takes the next folder and the image file keeps its own', async () => {
    await started(NAME, 'files');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
    const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
    const open = openWindowNames();
    try {
      const attached = await attachedWindowOpening(NAME, open);
      await openFolderIn(attached, '/tmp');
      await waitFor(
        'the image file to hold /tmp',
        () =>
          Promise.resolve(
            existsSync(imageFile) &&
              readFileSync(imageFile, 'utf8').includes('"/tmp"'),
          ),
        120_000,
      ).catch((caught: unknown) => {
        throw new Error(
          `${String(caught)}: ${JSON.stringify(windowNames())} ${containersLog().slice(-25).join(' | ')}`,
        );
      });
      const made = JSON.parse(readFileSync(imageFile, 'utf8')) as unknown;
      mkdirSync(storage('nameConfigs'), {recursive: true});
      writeFileSync(namedFile, '// mine\n{"remoteUser": "root"}');
      const reloaded = await reopenedWindow(attached, open);
      await openFolderIn(reloaded, '/var');
      await waitFor(
        'the name file to hold /var',
        () =>
          Promise.resolve(readFileSync(namedFile, 'utf8').includes('"/var"')),
        120_000,
      );
      const named = readFileSync(namedFile, 'utf8');
      deepStrictEqual(
        [
          made,
          named.startsWith('// mine'),
          JSON.parse(named.replace('// mine', '')),
          JSON.parse(readFileSync(imageFile, 'utf8')),
        ],
        [
          {workspaceFolder: '/tmp'},
          true,
          {remoteUser: 'root', workspaceFolder: '/var'},
          {workspaceFolder: '/tmp'},
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-3 (c4241-title): three fresh containers whose name file has workspaceFolder /root each open a window on /root titled with the container’s image and name once connected, not with the scheme’s bare suffix', async () => {
    const open = openWindowNames();
    const titles: string[] = [];
    const expected: string[] = [];
    try {
      for (const attempt of [1, 2, 3]) {
        const name = `c4241-title-${String(attempt)}-${Date.now().toString(36)}`;
        await started(name, 'files');
        mkdirSync(storage('nameConfigs'), {recursive: true});
        writeFileSync(
          path.join(storage('nameConfigs'), `${name}.json`),
          '{"workspaceFolder": "/root", "remoteUser": "root"}',
        );
        const image = await docker(
          'inspect',
          '--format',
          '{{.Config.Image}}',
          name,
        );
        expected.push(`[root [Container ${image} (${name})${engineSuffix()}]]`);
        await pickedContainerAmong(`/${name}`);
        let window = '';
        await waitFor(
          'the attached window to open /root',
          async () => {
            [window = ''] = openWindowNames().filter(
              each => !open.includes(each),
            );
            return (
              window !== '' &&
              (await windowTitle(window).catch(() => '')).startsWith('[root')
            );
          },
          180_000,
        );
        await waitFor(
          'the container in the title',
          async () => (await windowTitle(window)).includes('[Container '),
          30_000,
        ).catch(() => undefined);
        titles.push(await windowTitle(window));
        await closedWindowsBut(open);
        await removeGroup('files');
      }
      deepStrictEqual(titles, expected);
    } finally {
      await closedWindowsBut(open);
      await removeGroup('files');
    }
  });

  it('F-0602 AC-9, AC-10, AC-55 (c3829-local-picker): in a local window the named command is not in the palette and its keybinding shows the dialog of S230 and writes no file; Open Attached Container Configuration File... lists No configuration found. alone and choosing it opens nothing, and with files it lists names, then images, as plain rows of one choice, and opens the one chosen as a preview', async () => {
    const listed = (
      await paletteRows('local', 'Open Named Container Configuration File')
    ).filter(label => label.includes('Open Named'));
    await callCommand('local', NAMED).catch(() => undefined);
    const modal = await waitForDialog('local', 60_000);
    await answerDialog('local', 'OK');
    const written = ['imageConfigs', 'nameConfigs'].flatMap(kind =>
      existsSync(storage(kind)) ? readdirSync(storage(kind)) : [],
    );
    const tabsBefore = (await editorTabNames('local')).flat();
    const none = await pickerShown('No configuration found.');
    const tabsAfterNone = (await editorTabNames('local')).flat();
    mkdirSync(storage('nameConfigs'), {recursive: true});
    mkdirSync(storage('imageConfigs'), {recursive: true});
    for (const file of [
      path.join(storage('nameConfigs'), 'Zebra-x.json'),
      path.join(storage('nameConfigs'), 'apple-x.json'),
      path.join(
        storage('imageConfigs'),
        'localhost%3a5000%2fx%2fa_b.c%3aV1.0_X.json',
      ),
      path.join(storage('imageConfigs'), 'alpine%3alatest.json'),
    ]) {
      writeFileSync(file, '{\n}');
    }
    const full = await pickerShown('apple-x');
    await previewOf('local', 'apple-x.json');
    deepStrictEqual(
      [
        listed,
        [modal.details, modal.buttons],
        written,
        none,
        tabsAfterNone,
        full,
      ],
      [
        [],
        [
          'Named configurations are only available for Docker containers.',
          ['OK'],
        ],
        [],
        {
          placeholder: 'Choose a configuration file',
          rows: ['No configuration found.'],
          focused: ['No configuration found.'],
          plain: true,
          closed: true,
        },
        tabsBefore,
        {
          placeholder: 'Choose a configuration file',
          rows: [
            'apple-x',
            'Zebra-x',
            'alpine:latest',
            'localhost:5000/x/a_b.c:V1.0_X',
          ],
          focused: ['apple-x'],
          plain: true,
          closed: true,
        },
      ],
    );
  });

  it('F-0602 AC-2 (c3829-named-applies): the named command opens the name file as an opening brace and a closing brace, not a copy of the image file, and after the window reloads Open Container Configuration File opens that file and not the image file', async () => {
    await started(NAME, 'named');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    // A folder no other row of the file opens: the window the attach opens takes the folder's name, and a name an
    // earlier row's window has taken would give no new window to wait for.
    const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
    mkdirSync(storage('imageConfigs'), {recursive: true});
    writeFileSync(imageFile, '{"workspaceFolder": "/usr"}');
    const open = openWindowNames();
    try {
      const attached = await attachedWindow(NAME, open);
      await startInWindow(attached, NAMED);
      await previewOf(attached, `${NAME}.json`);
      const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
      const made = readFileSync(namedFile, 'utf8');
      await inWindow(attached, 'workbench.action.closeAllEditors');
      // reloadWindow gives the window back once its agent has activated, before the reconnect has finished
      const mark = containersLog().length;
      await reloadWindow(attached);
      await connectedWindow(attached, mark);
      await startInWindow(attached, 'remote-containers.openDevContainerFile');
      await previewOf(attached, `${NAME}.json`);
      deepStrictEqual(
        [
          made,
          (await editorTabNames(attached))
            .flat()
            .filter(label => label.endsWith(', preview')),
          readFileSync(imageFile, 'utf8'),
        ],
        [NEW_FILE, [`${NAME}.json, preview`], '{"workspaceFolder": "/usr"}'],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('named');
    }
  });

  it('F-0602 AC-11 (c3829-named-hidden): the palette of a local window and of a window opened in a container does not list Open Named Container Configuration File (the Kubernetes pod window is the manifest row c3829-manifest)', async () => {
    const folder = devContainerFolder('c3829-named-hidden', {name: 'Hidden'});
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      const listed = [];
      for (const name of ['local', window]) {
        listed.push(
          (await paletteRows(name, 'Named Container Configuration')).filter(
            label => label.includes('Open Named'),
          ),
        );
      }
      deepStrictEqual(listed, [[], []]);
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0602 AC-27 (c3829-image-names): containers created from an image as written without and with :latest give two different files, one named for each reference', async () => {
    const base = `c3829-names-${variable('HARNESS_RUN_ID')}`;
    await docker('tag', variable('HARNESS_DEVCONTAINER_IMAGE'), base);
    const names = [`${NAME}-bare`, `${NAME}-tagged`];
    // One group for each, so that the picker of each window lists its own container alone.
    await started(names[0] ?? '', 'names-bare', base);
    await started(names[1] ?? '', 'names-tagged', `${base}:latest`);
    const opened: string[] = [];
    const open = openWindowNames();
    try {
      for (const name of names) {
        const attached = await attachedWindow(name, openWindowNames());
        await startInWindow(attached, 'remote-containers.openDevContainerFile');
        await waitFor(
          'a preview tab',
          async () =>
            (await editorTabNames(attached))
              .flat()
              .some(label => label.endsWith(', preview')),
          60_000,
        );
        opened.push(
          ...(await editorTabNames(attached))
            .flat()
            .filter(label => label.endsWith(', preview')),
        );
        await closeWindow(attached);
      }
      deepStrictEqual(opened, [
        `${base}.json, preview`,
        `${base}%3alatest.json, preview`,
      ]);
    } finally {
      await closedWindowsBut(open);
      await removeGroup('names-bare');
      await removeGroup('names-tagged');
      await docker('rmi', base).catch(() => undefined);
    }
  });

  it('F-0602 AC-38 (c3829-schema-warning): in the editor an extension entry that starts with a dash in the attach file shows a schema warning on that line', async () => {
    await started(NAME, 'schema');
    const open = openWindowNames();
    let attached = '';
    try {
      attached = await attachedWindow(NAME, open);
      await startInWindow(attached, 'remote-containers.openDevContainerFile');
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        NAME,
      );
      await previewOf(attached, fileNameOf(image));
      await inWindow(attached, 'editor.action.selectAll');
      await inWindow(attached, 'editor.action.insertSnippet', {
        snippet: '{"extensions": ["-a.b"]}',
      });
      await waitFor(
        'a warning on the entry',
        async () =>
          (await problemsOf(attached)).some(
            problem => problem.severity === 'warning',
          ),
        60_000,
      );
      deepStrictEqual(
        [
          (await problemsOf(attached)).map(problem => [
            path.basename(problem.file),
            problem.severity,
            problem.line,
          ]),
          // The language status of the editor: the file is validated against a schema the extension configured.
          (await statusItem(attached, 'status.languageStatus')).ariaLabel,
        ],
        [
          [[fileNameOf(image), 'warning', 1]],
          'Editor Language Status: Schema validated, JSON schema configured',
        ],
      );
    } finally {
      // The typed entry leaves the file unsaved, which a window's close would ask about: put the file back first.
      if (attached !== '') {
        await inWindow(attached, 'workbench.action.files.revert').catch(
          () => undefined,
        );
        await closeWindow(attached).catch(() => undefined);
      }
      await closedWindowsBut(open);
      await removeGroup('schema');
    }
  });

  it('F-0602 AC-56 (c3829-named-dev-container): the by-name keybinding in a window opened in a container creates no Docker object and no file, and the window still answers a command', async () => {
    const folder = devContainerFolder('c3829-named-dev', {name: 'Named'});
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      async function dockerState(): Promise<string[]> {
        return Promise.all(
          [
            ['ps', '-a', '--format', '{{.ID}} {{.State}}'],
            ['volume', 'ls', '-q'],
            ['images', '-q', '--no-trunc'],
          ].map(async parameters => {
            const text = await docker(...parameters);
            return text.split('\n').sort().join(',');
          }),
        );
      }
      // Each file with its content: a file that is changed shows as much as a file that is made.
      function filesOf(): Array<Array<[string, string]>> {
        return ['imageConfigs', 'nameConfigs'].map(kind =>
          existsSync(storage(kind))
            ? readdirSync(storage(kind))
                .sort()
                .map((file): [string, string] => [
                  file,
                  readFileSync(path.join(storage(kind), file), 'utf8'),
                ])
            : [],
        );
      }
      // A file of each kind that is there already, so that a file the keybinding changes shows as much as one it makes.
      for (const kind of ['imageConfigs', 'nameConfigs']) {
        mkdirSync(storage(kind), {recursive: true});
        writeFileSync(seedFile(kind), SEED_CONTENT);
      }
      const filesBefore = filesOf();
      const dockerBefore = await dockerState();
      await callCommand(window, NAMED).catch(() => undefined);
      // The dialog of S230 may show; the other outcomes pass with none.
      await waitForDialog(window, 10_000).then(
        () => answerDialog(window, 'OK'),
        () => undefined,
      );
      await new Promise(resolve => setTimeout(resolve, 3_000));
      await inWindow(window, 'workbench.action.closeAllEditors');
      deepStrictEqual(
        [filesOf(), await dockerState()],
        [filesBefore, dockerBefore],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
      for (const kind of ['imageConfigs', 'nameConfigs']) {
        rmSync(seedFile(kind), {force: true});
      }
    }
  });

  it('F-0602 AC-57 (c3829-files-survive): removing the container leaves the image file and the name file on disk, and the picker of Open Attached Container Configuration File... still lists both', async () => {
    await started(NAME, 'survive');
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const open = openWindowNames();
    try {
      const attached = await attachedWindow(NAME, open);
      await startInWindow(attached, 'remote-containers.openDevContainerFile');
      await previewOf(attached, fileNameOf(image));
      await startInWindow(attached, NAMED);
      await previewOf(attached, `${NAME}.json`);
      await closedWindowsBut(open);
      await removeGroup('survive');
      const listed = await pickerShown(NAME);
      deepStrictEqual(
        [
          listed.rows,
          existsSync(path.join(storage('imageConfigs'), fileNameOf(image))),
          existsSync(path.join(storage('nameConfigs'), `${NAME}.json`)),
        ],
        [[NAME, image], true, true],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('survive');
    }
  });
});

/** The content of the files AC-56 puts in the folders of the configuration files before the keybinding. */
const SEED_CONTENT = '{"workspaceFolder": "/seed"}';

/** The file AC-56 puts in the folder of `kind`, which it removes after. */
function seedFile(kind: string): string {
  return path.join(storage(kind), 'c3829-seed-56.json');
}

/**
 * Opens the picker in the local window, reads what it shows (its rows, the focused one, whether each row is a plain
 * label with no icon, description or detail in a single-select list), chooses the row `choose` and gives whether the
 * picker closed.
 */
async function pickerShown(choose: string): Promise<{
  placeholder: string;
  rows: string[];
  focused: string[];
  plain: boolean;
  closed: boolean;
}> {
  await startInWindow('local', PICKER);
  await waitForQuickPick('local', 60_000);
  const facts = await quickPickFacts('local');
  const rows = await detailedQuickPickRows('local');
  await chooseQuickPickRow('local', choose);
  await waitFor(
    'the picker to close',
    async () => (await quickPickOf('local')) === undefined,
    30_000,
  );
  return {
    placeholder: facts?.placeholder ?? '',
    rows: rows.map(entry => entry.label),
    focused: rows.filter(entry => entry.focused).map(entry => entry.label),
    plain:
      facts?.multiSelect === false &&
      rows.every(
        entry =>
          entry.icons.length === 0 &&
          entry.description === '' &&
          entry.detail === '',
      ),
    closed: (await quickPickOf('local')) === undefined,
  };
}
