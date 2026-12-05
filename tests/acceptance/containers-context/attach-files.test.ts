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
  docker,
  listingOnly,
  pickedContainer,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  callCommand,
  closeWindow,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  detailedQuickPickRows,
  chooseQuickPickRow,
  editorTabNames,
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

/** The file name of an image as the extension writes it. */
function fileNameOf(image: string): string {
  return `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`;
}

describe('Attach configuration files (card #3829, F-0602)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  beforeEach(clearedFiles);

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  it('F-0602 AC-1, AC-22, AC-39 (c3829-attached-commands): an attached window lists the three commands, Open Container Configuration File opens the image file as a preview tab made as an opening brace and a closing brace, the named command opens a file of its own that is not a copy of it, and running it again leaves that file as it is', async () => {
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
          '{\n}',
          '{\n}',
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
        [],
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
