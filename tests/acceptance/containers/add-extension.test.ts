/**
 * @fileoverview Add to devcontainer.json on a single folder's own configuration (card #5831, F-0809 part 1): where the
 * command is offered, the edit it makes to the buffer of the configuration and what it leaves on disk, and what it says
 * when the extension is already there, the configuration cannot be edited or there is none. The extension the rows add
 * is Dev Containers itself, the one extension the containers launches install; the command is run through the agent with
 * the argument the Extensions view passes (`{identifier: {id}}`), which is the code the menu item runs.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  activeEditorTextOf,
  closeWindow,
  containersLog,
  containersLogSince,
  dirtyDocumentsOf,
  inWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  acceptQuickPick,
  answerDialog,
  editorTabs,
  extensionContextMenu,
  extensionsViewSections,
  notifications,
  notificationsSettled,
  pressEscape,
  quickPickOf,
  quickPickRows,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {docker} from './resolve-support.ts';

const COMMAND = 'remote-containers.addExtensionToConfig';
const MENU_ITEM = 'Add to devcontainer.json';
const ADDED = 'Extension has been added to the Dev Container configuration.';
const ALREADY =
  'Extension is already included in the Dev Container configuration.';
const NO_FILE = 'No container configuration file found.';
/** The notice that every window on a folder with a configuration shows by itself, which the command does not make. */
const REOPEN_PROMPT =
  'Folder contains a Dev Container configuration file. Reopen folder to develop in a container (learn more).';

/** The notifications of window `name`, once a late one has been drawn, without the reopen prompt of the folder. */
async function noticesOf(window: string): Promise<string[]> {
  return (await notificationsSettled(window)).filter(
    text => text !== REOPEN_PROMPT,
  );
}

const MANIFEST = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'packages',
      'remote-containers',
      'package.json',
    ),
    'utf8',
  ),
) as {name: string; publisher: string; displayName: string};
const EXTENSION = `${MANIFEST.publisher}.${MANIFEST.name}`;

/** A folder of the run named `label` whose `.devcontainer/devcontainer.json` is `text`, when there is one. */
function folderWith(label: string, text?: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  if (text !== undefined) {
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(configFileOf(folder), text);
  }
  return folder;
}

/** The configuration file of `folder`. */
function configFileOf(folder: string): string {
  return path.join(folder, '.devcontainer', 'devcontainer.json');
}

/** `text` without its own-line comments, parsed; none when it does not parse, which a row then finds in its comparison. */
function parsedWithoutComments(text: string): {
  image?: string;
  extensions?: unknown;
  customizations?: {vscode?: {extensions?: unknown}};
} {
  try {
    return JSON.parse(text.replaceAll(/^\s*\/\/.*$/gm, '')) as never;
  } catch {
    return {};
  }
}

/** The extensions list of the configuration `text`, from `customizations.vscode`. */
function listedIn(text: string): unknown {
  return parsedWithoutComments(text).customizations?.vscode?.extensions;
}

/** Runs the command with the argument the Extensions view hands it for the extension of the rows. */
function runCommand(window: string): Promise<void> {
  return inWindow(window, COMMAND, {identifier: {id: EXTENSION}});
}

/** Waits until window `name` shows no quick pick (its rows stay in the page once it is hidden), so the next read is of the pick that opens next. */
async function pickClosed(name: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await quickPickOf(name)) === undefined) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`the quick pick of window ${name} did not close`);
}

/** What `shown` gives, or none when it ends without it: a row that reads a wait as a value compares it, where a thrown wait would only time out. */
function shownOrNone<Shown>(shown: Promise<Shown>): Promise<Shown | undefined> {
  return shown.then(
    value => value,
    () => undefined,
  );
}

/** What a row sees of the window after the command has ended. */
interface Aftermath {
  notices: string[];
  buffer: string | null;
  dirty: string[];
  tabs: string[];
  disk: string;
  log: string[];
}

/** Opens a window on a folder with the configuration `text`, runs the command, and gives what it left; the window closes after. */
async function ranOn(
  label: string,
  text: string,
  before: (window: string) => Promise<void> = () => Promise.resolve(),
): Promise<Aftermath & {window: string}> {
  const folder = folderWith(label, text);
  const window = await openFolderWindow(folder);
  try {
    await before(window);
    const mark = containersLog().length;
    await runCommand(window);
    const notices = await noticesOf(window);
    return {
      window,
      notices,
      buffer: await activeEditorTextOf(window),
      dirty: await dirtyDocumentsOf(window),
      tabs: (await editorTabs(window)).map(entry => entry.label),
      disk: readFileSync(configFileOf(folder), 'utf8'),
      log: containersLogSince(mark).filter(line =>
        /Add to devcontainer\.json|addExtension/iu.test(line),
      ),
    };
  } finally {
    await closeWindow(window).catch(() => undefined);
  }
}

describe('Add to devcontainer.json on a single folder (card #5831, F-0809 part 1)', function () {
  this.timeout(300_000);

  it('F-0809 AC-1 (c5831-menu): the Extensions view’s context menu of an installed extension offers the item between the Copy group and the Settings group', async () => {
    const window = await openFolderWindow(
      folderWith('c5831-menu', '{"image": "x"}\n'),
    );
    try {
      await inWindow(window, 'workbench.view.extensions');
      await inWindow(
        window,
        'workbench.extensions.action.clearExtensionsSearchResults',
      );
      await waitFor(
        'the Extensions view to list the extension',
        async () =>
          (await extensionsViewSections(window)).some(section =>
            section.entries.includes(MANIFEST.displayName),
          ),
        30_000,
      );
      const menu = await extensionContextMenu(window, MANIFEST.displayName);
      const position = menu.indexOf(MENU_ITEM);
      deepStrictEqual(
        [
          menu[position - 1],
          menu[position + 1]?.startsWith('Settings') ?? false,
        ],
        ['Copy Extension ID', true],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0809 AC-4, AC-5, AC-13 (c5831-added): an extension not listed is added to a new unsaved customizations.vscode.extensions array in the opened configuration, with the added notice, the file unchanged, and no log entry or container', async () => {
    const original = '{\n  "image": "x"\n}\n';
    const folder = folderWith('c5831-added', original);
    const window = await openFolderWindow(folder);
    try {
      const mark = containersLog().length;
      await runCommand(window);
      const notices = await noticesOf(window);
      deepStrictEqual(
        {
          notices,
          listed: listedIn((await activeEditorTextOf(window)) ?? '{}'),
          dirty: (await dirtyDocumentsOf(window)).map(file =>
            path.basename(file),
          ),
          disk: readFileSync(configFileOf(folder), 'utf8'),
          log: containersLogSince(mark).filter(line =>
            /Add to devcontainer\.json|addExtension/iu.test(line),
          ),
          containers: await docker(
            'ps',
            '-a',
            '-q',
            '--filter',
            `label=devcontainer.local_folder=${folder}`,
          ),
        },
        {
          notices: [ADDED],
          listed: [EXTENSION],
          dirty: ['devcontainer.json'],
          disk: original,
          log: [],
          containers: '',
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0809 AC-6 (c5831-dirty-duplicate): run again over the unsaved buffer that holds the extension, the command makes no edit and says it is already included', async () => {
    const folder = folderWith('c5831-dirty', '{\n  "image": "x"\n}\n');
    const window = await openFolderWindow(folder);
    try {
      await runCommand(window);
      await notificationsSettled(window);
      const first = await activeEditorTextOf(window);
      await runCommand(window);
      await waitFor(
        'the already-included notice',
        async () => (await notifications(window)).includes(ALREADY),
        15_000,
      );
      deepStrictEqual(
        [
          await activeEditorTextOf(window),
          readFileSync(configFileOf(folder), 'utf8'),
        ],
        [first, '{\n  "image": "x"\n}\n'],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0809 AC-6, AC-13, AC-41, AC-42 (c5831-listed): an extension the file on disk lists, in its own list or in the legacy top-level one, opens no editor, changes nothing and says it is already included', async () => {
    const forms: Array<[string, string]> = [
      [
        'c5831-listed-own',
        `{"customizations": {"vscode": {"extensions": ["${EXTENSION}"]}}}\n`,
      ],
      [
        'c5831-listed-legacy',
        `{"extensions": ["${EXTENSION}"], "customizations": {"vscode": {"extensions": ["a.b"]}}}\n`,
      ],
    ];
    const seen: Array<Record<string, unknown>> = [];
    for (const [label, text] of forms) {
      const result = await ranOn(label, text);
      seen.push({
        label,
        notices: result.notices,
        tabs: result.tabs,
        disk: result.disk === text,
        log: result.log,
      });
    }
    deepStrictEqual(
      seen,
      forms.map(([label]) => ({
        label,
        notices: [ALREADY],
        tabs: [],
        disk: true,
        log: [],
      })),
    );
  });

  it('F-0809 AC-8, AC-14 (c5831-append): the id is appended to the one customizations.vscode.extensions array, and a legacy top-level extensions array is left as it was', async () => {
    const forms: Array<[string, string]> = [
      [
        'c5831-append-own',
        '{\n  "customizations": {\n    "vscode": {\n      "extensions": ["a.b"]\n    }\n  }\n}\n',
      ],
      [
        'c5831-append-both',
        '{\n  "extensions": ["x.y"],\n  "customizations": {\n    "vscode": {\n      "extensions": ["a.b"]\n    }\n  }\n}\n',
      ],
    ];
    const seen: Array<Record<string, unknown>> = [];
    for (const [label, text] of forms) {
      const result = await ranOn(label, text);
      const buffer = result.buffer ?? '';
      seen.push({
        label,
        listed: listedIn(buffer),
        legacy: parsedWithoutComments(buffer).extensions,
        customizationsKeys: buffer.split('"customizations"').length - 1,
        vscodeKeys: buffer.split('"vscode"').length - 1,
      });
    }
    deepStrictEqual(seen, [
      {
        label: 'c5831-append-own',
        listed: ['a.b', EXTENSION],
        legacy: undefined,
        customizationsKeys: 1,
        vscodeKeys: 1,
      },
      {
        label: 'c5831-append-both',
        listed: ['a.b', EXTENSION],
        legacy: ['x.y'],
        customizationsKeys: 1,
        vscodeKeys: 1,
      },
    ]);
  });

  it('F-0809 AC-16 (c5831-tabs): a configuration indented with tabs gets the new lines indented with tabs', async () => {
    const result = await ranOn('c5831-tabs', '{\n\t"image": "x"\n}\n');
    const buffer = result.buffer ?? '';
    const lines = buffer.split('\n');
    deepStrictEqual(
      {
        listed: listedIn(buffer),
        spaced: lines.filter(line => line.startsWith(' ')),
        tabbed: lines.some(line => line.startsWith('\t')),
      },
      {listed: [EXTENSION], spaced: [], tabbed: true},
    );
  });

  it('F-0809 AC-24 (c5831-comments): a comment before the edited region and one after it survive, with a comma after the preceding key', async () => {
    const result = await ranOn(
      'c5831-comments',
      '{\n  // before\n  "image": "x"\n  // after\n}\n',
    );
    const buffer = result.buffer ?? '';
    deepStrictEqual(
      {
        comments: [buffer.includes('// before'), buffer.includes('// after')],
        image: parsedWithoutComments(buffer).image,
        listed: listedIn(buffer),
      },
      {comments: [true, true], image: 'x', listed: [EXTENSION]},
    );
  });

  it('F-0809 AC-29 (c5831-opt-out): an opt-out entry for the extension does not count as listing it: the ordinary notice shows and the plain id is appended beside it', async () => {
    const result = await ranOn(
      'c5831-opt-out',
      `{"customizations": {"vscode": {"extensions": ["-${EXTENSION}"]}}}\n`,
    );
    deepStrictEqual(
      [result.notices, listedIn(result.buffer ?? '{}')],
      [[ADDED], [`-${EXTENSION}`, EXTENSION]],
    );
  });

  it('F-0809 AC-39 (c5831-unusable): a configuration that is not JSON, or whose list is not an array, shows an error, opens no editor, shows neither notice and leaves the file as it was', async () => {
    const texts = [
      'not json at all\n',
      '{"customizations": {"vscode": {"extensions": "a.b"}}}\n',
    ];
    const seen: Array<Record<string, unknown>> = [];
    for (const [index, text] of texts.entries()) {
      const result = await ranOn(`c5831-unusable-${String(index)}`, text);
      seen.push({
        tabs: result.tabs,
        added: result.notices.includes(ADDED),
        already: result.notices.includes(ALREADY),
        shown: result.notices.length,
        disk: result.disk === text,
      });
    }
    deepStrictEqual(
      seen,
      texts.map(() => ({
        tabs: [],
        added: false,
        already: false,
        shown: 1,
        disk: true,
      })),
    );
  });

  it('F-0809 AC-40 (c5831-recoverable): a recoverable syntax error is left in place and the ordinary edit and notice happen, with the file on disk unchanged', async () => {
    const text = '{\n  "image": "x"\n  "name": "y"\n}\n';
    const result = await ranOn('c5831-recoverable', text);
    const buffer = result.buffer ?? '';
    deepStrictEqual(
      {
        notices: result.notices,
        added: buffer.includes(EXTENSION),
        errorKept: /"x"\s*\n\s*"name"/u.test(buffer),
        disk: result.disk === text,
      },
      {notices: [ADDED], added: true, errorKept: true, disk: true},
    );
  });

  it('F-0809 AC-11, AC-12 (c5831-no-file): with no configuration the modal offers Cancel and Add Files...; Cancel leaves the folder as it was, and Add Files... opens the Add Dev Container Configuration Files pick', async () => {
    const folder = folderWith('c5831-no-file');
    const window = await openFolderWindow(folder);
    try {
      runCommand(window).catch(() => undefined);
      const dialog = await shownOrNone(waitForDialog(window, 60_000));
      await answerDialog(window, 'Cancel').catch(() => undefined);
      const afterCancel = readdirSync(folder);
      runCommand(window).catch(() => undefined);
      const again = await shownOrNone(waitForDialog(window, 60_000));
      await answerDialog(window, 'Add Files...').catch(() => undefined);
      const pick = await shownOrNone(waitForQuickPick(window));
      await pressEscape(window).catch(() => undefined);
      deepStrictEqual(
        [
          dialog?.details,
          dialog?.buttons,
          again?.details,
          afterCancel,
          pick === undefined ? 0 : pick.items.length > 0 ? 1 : 0,
        ],
        [NO_FILE, ['Cancel', 'Add Files...'], NO_FILE, [], 1],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0809 AC-17 (c5831-pick-again): with two configurations the pick is shown again, with the same items in the same order, each time the command runs', async () => {
    const folder = folderWith('c5831-pick-again', '{"image": "x"}\n');
    mkdirSync(path.join(folder, '.devcontainer', 'second'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'second', 'devcontainer.json'),
      '{"image": "y"}\n',
    );
    const window = await openFolderWindow(folder);
    try {
      const shown: string[][] = [];
      for (let round = 0; round < 2; round += 1) {
        runCommand(window).catch(() => undefined);
        await waitForQuickPick(window);
        shown.push(
          (await quickPickRows(window)).map(
            entry => `${entry.label} | ${entry.description}`,
          ),
        );
        await acceptQuickPick(window);
        await pickClosed(window);
        await notificationsSettled(window);
      }
      deepStrictEqual([shown[0]?.length, shown[1]], [2, shown[0]]);
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
