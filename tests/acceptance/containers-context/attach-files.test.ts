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
  closedWindowsBut,
  reopenedWindow,
  docker,
  listingOnly,
  pickedContainer,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  activeEditorOf,
  callCommand,
  inWindow,
  closeWindow,
  openWindowNames,
  containersLog,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerFolderDialog,
  windowTitle,
  detailedQuickPickRows,
  chooseQuickPickRow,
  editorTabNames,
  editorTabs,
  pressEscape,
  paletteRows,
  quickPickFacts,
  quickPickOf,
  rememberPage,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

const NAME = 'c3829-files';
const PICKER = 'remote-containers.openAttachDevContainerFile';
const NAMED = 'remote-containers.openAttachConfigByNameFile';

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

/** The file name of an image as the extension writes it. */
function fileNameOf(image: string): string {
  return `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`;
}

/** Opens the folder `folder` in the attached window `window` with the folder dialog. */
async function openFolderIn(window: string, folder: string): Promise<void> {
  void inWindow(window, 'workbench.action.files.openFolder').catch(
    () => undefined,
  );
  await answerFolderDialog(window, folder);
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
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(NAME, 'files'),
    );
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const before = windowNames();
    let added: string[] = [];
    try {
      await pickedContainer(`/${NAME}`);
      await waitFor(
        'a new window',
        () => Promise.resolve(windowNames().length > before.length),
        120_000,
      );
      added = windowNames().filter(name => !before.includes(name));
      const [attached = ''] = added;
      await waitFor(
        'the new window to connect as an attached container',
        async () =>
          (await windowState(attached)).remoteName === 'attached-container',
        240_000,
      );
      const listed = (
        await paletteRows(attached, 'Container Configuration File')
      ).filter(label => label.startsWith('Dev Containers: '));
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
      for (const name of added) {
        await closeWindow(name).catch(() => undefined);
      }
      await removeGroup('files');
    }
  });

  it('F-0602 AC-13, AC-15 (c3829-write-back): with a workspaceFolder in the attach file the window opens that folder; saving the remote machine settings copies them whole into the file and mirrors a removed key, and opening another folder replaces the file’s workspaceFolder and keeps its comment and its other keys', async () => {
    await started(NAME, 'files');
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(NAME, 'files'),
    );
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
    const before = windowNames();
    const open = openWindowNames();
    // The file is replaced by each save and by the folder write: it is never missing in between.
    let missing = 0;
    const watcher = setInterval(() => {
      if (!existsSync(imageFile)) {
        missing += 1;
      }
    }, 1);
    try {
      const attached = await attachedWindow(NAME, before);
      await inWindow(attached, 'workbench.action.openRemoteSettingsFile');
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
        );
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
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(NAME, 'files'),
    );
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
      await inWindow(attached, 'workbench.action.openRemoteSettingsFile');
      // The settings editor shows no tab of its own in the page; the window reports it as its active editor.
      await waitFor(
        'the remote machine settings to open',
        async () =>
          (await activeEditorOf(attached))?.endsWith('settings.json') ?? false,
        60_000,
      );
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
      // A tab's label shows the file's name without its extension.
      const imageTabs = (await editorTabs(attached)).filter(
        shown => shown.label === path.basename(fileNameOf(image), '.json'),
      );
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
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(NAME, 'files'),
    );
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const imageFile = path.join(storage('imageConfigs'), fileNameOf(image));
    const namedFile = path.join(storage('nameConfigs'), `${NAME}.json`);
    const before = windowNames();
    const open = openWindowNames();
    try {
      const attached = await attachedWindow(NAME, before);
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
});

/** Waits until window `name` shows `file` as a preview tab, as the tab names itself. */
async function previewOf(name: string, file: string): Promise<void> {
  await waitFor(
    `${file} to open as a preview tab`,
    async () =>
      (await editorTabNames(name))
        .flat()
        .some(label => label === `${file}, preview`),
    60_000,
  );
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
