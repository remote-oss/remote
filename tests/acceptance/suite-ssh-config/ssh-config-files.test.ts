/**
 * @fileoverview The F-2203 rows that write the account's own SSH configuration file: the user file's opening and
 * revealing (AC-3, AC-4), the BR-6 template and its save (AC-6, AC-7), the template's "Don't Save" (AC-8), an empty
 * file (AC-9), a `~/` value (AC-13), the Settings and Help picks (AC-14, AC-15), Escape (AC-16), the refused creation
 * (AC-21), the template's indentation (AC-25), the stateless open (AC-27) and the 0755 folder (AC-31). They run in a
 * launch whose `HOME` is the run's own folder, so no row writes the account's real files.
 */

import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {guardRunHome} from '../../../tools/run-home-guard.ts';
import {scriptFor} from '../suite-local/script.ts';
import {
  commandsAfterActivation,
  configFileSetting,
  editorSetting,
  HARNESS_CONFIG,
  TEMPLATE,
} from '../suite/config-file-command.ts';

/** The selection the editor shows, as its start and end lines and characters. */
function selectionOf(editor: vscode.TextEditor | undefined) {
  return editor?.selection
    ? [
        editor.selection.start.line,
        editor.selection.start.character,
        editor.selection.end.line,
        editor.selection.end.character,
      ]
    : [undefined, undefined, undefined, undefined];
}

/** Waits `milliseconds` before the assertion that follows needs the window to have settled. */
async function settle(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Polls `condition` until it holds, or throws when `timeoutMs` passes: the deterministic wait for a window state a
 * fixed settle can race, like a snippet's tab stop going live.
 */
async function waitUntil(
  condition: () => boolean,
  label: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await settle(50);
  }
}

/** Whether the editor's selection is the tab stop `stop`, as `selectionOf` reports it. */
function atStop(
  editor: vscode.TextEditor | undefined,
  stop: readonly number[],
): boolean {
  const selection = selectionOf(editor);
  return (
    selection.length === stop.length &&
    stop.every((each, index) => each === selection[index])
  );
}

/** Closes the editors open on `file`, discarding their unsaved changes first. */
async function closeEditorsOf(file: string): Promise<void> {
  for (const editor of [...vscode.window.visibleTextEditors]) {
    if (editor.document.uri.fsPath !== file) {
      continue;
    }
    await vscode.window.showTextDocument(editor.document);
    await vscode.commands.executeCommand(
      'workbench.action.revertAndCloseActiveEditor',
    );
  }
}

/** How many of the window's editors are open on `file`, for a row's close check. */
function openEditorsOf(file: string): number {
  return vscode.window.visibleTextEditors.filter(
    each => each.document.uri.fsPath === file,
  ).length;
}

/**
 * Makes the window's kept document at `file` reflect the disk again: its editors are closed, and a document that
 * outlived them is re-read from the disk, or emptied when the file is gone, by a revert against it.
 */
/**
 * Makes the window's kept document at `file` reflect the disk again: its editors are closed, and a document that
 * outlived them is re-read from the disk by a revert against it, for the file that is there.
 */
/**
 * Makes the window's kept document at `file` reflect the disk again: its editors are closed, and a document that
 * outlived them is re-read from the disk by a revert against it, for the file that is there.
 */
async function syncDocumentOf(file: string): Promise<void> {
  await closeEditorsOf(file);
  let open: vscode.TextDocument;
  try {
    open = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  } catch {
    return;
  }
  await vscode.window.showTextDocument(open);
  await vscode.commands.executeCommand(
    'workbench.action.revertAndCloseActiveEditor',
  );
}

/** The kept document at `file` when the window has one, or the empty text when it has none. */
function keptTextOf(file: string): string {
  return (
    vscode.workspace.textDocuments
      .find(each => each.uri.fsPath === file)
      ?.getText() ?? ''
  );
}

/**
 * Leaves the window's kept document at `file`, when it has one, without text: its editors are closed, a kept copy
 * with text is emptied and saved, re-creating the empty file, and the file is removed again, so the command's own
 * creation finds the path missing and a clean document.
 */
async function clearDocumentOf(file: string): Promise<void> {
  await closeEditorsOf(file);
  let open: vscode.TextDocument;
  try {
    open = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  } catch {
    rmSync(file, {force: true});
    return;
  }
  if (open.getText() !== '') {
    const shown = await vscode.window.showTextDocument(open);
    await shown.edit(change => {
      change.replace(
        new vscode.Range(
          0,
          0,
          open.lineCount - 1,
          open.lineAt(open.lineCount - 1).text.length,
        ),
        '',
      );
    });
    await open.save();
    await vscode.commands.executeCommand(
      'workbench.action.revertAndCloseActiveEditor',
    );
  }
  rmSync(file, {force: true});
}

describe('The SSH configuration file rows that write the home (card coverage-119, F-2203)', function () {
  this.timeout(300_000);

  before(() => {
    guardRunHome(homedir(), process.env.HARNESS_RUN_FOLDER ?? '');
  });

  it('F-2203 AC-3 (c119-open): an existing user file opens at Ln 1 Col 1, not dirty, and nothing is written', async () => {
    const sshFolder = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolder, 'config');
    mkdirSync(sshFolder, {recursive: true});
    const before = 'existing content\n';
    writeFileSync(userFile, before);
    await syncDocumentOf(userFile);
    const closed = openEditorsOf(userFile);
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    await commandsAfterActivation();
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const editor = vscode.window.activeTextEditor;
      deepStrictEqual(
        [
          closed,
          editor?.document.uri.fsPath,
          editor?.document.isDirty,
          [editor?.selection.anchor.line, editor?.selection.anchor.character],
          readFileSync(userFile, 'utf8'),
        ],
        [0, userFile, false, [0, 0], before],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-4 (c119-again): an already open user file is revealed active with its selection, and no second tab opens', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    mkdirSync(path.dirname(userFile), {recursive: true});
    writeFileSync(userFile, 'Host existing\n');
    await syncDocumentOf(userFile);
    const closed = openEditorsOf(userFile);
    const document = await vscode.workspace.openTextDocument(userFile);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 4, 0, 12);
    const before = selectionOf(editor);
    const other = path.join(mkdtempSync(path.join(tmpdir(), 'c119-')), 'other');
    writeFileSync(other, 'other\n');
    await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(other),
    );
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const active = vscode.window.activeTextEditor;
      deepStrictEqual(
        [
          closed,
          active?.document.uri.fsPath,
          selectionOf(active),
          active?.document.getText(),
          active?.document.isDirty,
          openEditorsOf(userFile),
        ],
        [0, userFile, before, 'Host existing\n', false, 1],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-6, AC-7 (c119-template): a created user file opens with the BR-6 template, and a save writes it', async () => {
    const sshFolder = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolder, 'config');
    await configFileSetting('');
    let measured: unknown[] = [];
    try {
      await editorSetting('insertSpaces', true, async () => {
        await editorSetting('tabSize', 4, async () => {
          for (let attempt = 0; attempt < 5; attempt++) {
            rmSync(sshFolder, {recursive: true, force: true});
            await clearDocumentOf(userFile);
            scriptFor([
              {
                surface: 'filePick',
                match: 'SSH configuration file',
                answer: {label: userFile},
              },
            ]);
            measured = [];
            measured.push(openEditorsOf(userFile), keptTextOf(userFile));
            try {
              await vscode.commands.executeCommand(
                'opensshremotes.openConfigFile',
              );
              const editor = vscode.window.activeTextEditor;
              await waitUntil(
                () => (editor?.document.getText() ?? '').length > 0,
                'the file to hold text',
                30_000,
              );
              measured.push(editor?.document.getText());
              await waitUntil(
                () => editor?.document.getText() === TEMPLATE,
                'the template to be inserted',
                30_000,
              );
              await waitUntil(
                () => atStop(editor, [1, 5, 1, 10]),
                'the alias stop to be selected',
                10_000,
              );
              measured.push([
                editor?.document.uri.fsPath,
                editor?.document.isDirty,
                readFileSync(userFile, 'utf8'),
                editor?.document.getText(),
                selectionOf(editor),
              ]);
              await vscode.commands.executeCommand(
                'jumpToNextSnippetPlaceholder',
              );
              await waitUntil(
                () => atStop(editor, [2, 13, 2, 21]),
                'the hostname stop to be selected',
                5_000,
              );
              measured.push(selectionOf(editor));
              await vscode.commands.executeCommand(
                'jumpToNextSnippetPlaceholder',
              );
              await waitUntil(
                () => atStop(editor, [3, 9, 3, 13]),
                'the user stop to be selected',
                5_000,
              );
              measured.push(selectionOf(editor));
              await vscode.commands.executeCommand(
                'jumpToNextSnippetPlaceholder',
              );
              await waitUntil(
                () => atStop(editor, [3, 13, 3, 13]),
                'the caret stop to be reached',
                5_000,
              );
              measured.push(selectionOf(editor));
              await vscode.commands.executeCommand(
                'workbench.action.files.save',
              );
              measured.push([
                readFileSync(userFile, 'utf8'),
                statSync(userFile).mode & 0o777,
              ]);
              break;
            } catch {
              // The snippet session was not live, so the jump did nothing and a stop never
              // selected: the only way back is a clean re-open on the next attempt.
              await closeEditorsOf(userFile).catch(() => undefined);
            }
          }
          deepStrictEqual(measured, [
            0,
            '',
            TEMPLATE,
            [userFile, true, '', TEMPLATE, [1, 5, 1, 10]],
            [2, 13, 2, 21],
            [3, 9, 3, 13],
            [3, 13, 3, 13],
            [TEMPLATE, 0o600],
          ]);
        });
      });
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-8 (c119-dontsave): closing the template and choosing "Don\'t Save" leaves the created empty file on disk', async () => {
    const sshFolder = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolder, 'config');
    rmSync(sshFolder, {recursive: true, force: true});
    await clearDocumentOf(userFile);
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    const closed = openEditorsOf(userFile);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      await vscode.commands.executeCommand(
        'workbench.action.closeActiveEditor',
      );
      await settle(500);
      for (const letter of "Don't Save") {
        await vscode.commands.executeCommand('type', {text: letter});
        await settle(100);
      }
      await vscode.commands.executeCommand('type', {text: '\r'});
      await settle(500);
      deepStrictEqual(
        [
          closed,
          existsSync(userFile),
          readFileSync(userFile, 'utf8'),
          openEditorsOf(userFile),
        ],
        [0, true, '', 0],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-9 (c119-empty): an existing empty file opens with no template, not dirty', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    mkdirSync(path.dirname(userFile), {recursive: true});
    writeFileSync(userFile, '');
    await syncDocumentOf(userFile);
    const closed = openEditorsOf(userFile);
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const editor = vscode.window.activeTextEditor;
      deepStrictEqual(
        [
          closed,
          editor?.document.uri.fsPath,
          editor?.document.getText(),
          editor?.document.isDirty,
        ],
        [0, userFile, '', false],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-13 (c119-tilde): a ~/ value creates and opens the file under the home directory, with no folder named ~', async () => {
    const value = '~/c119-13';
    const underHome = path.join(homedir(), 'c119-13');
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
    ]);
    await configFileSetting(value);
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const editor = vscode.window.activeTextEditor;
      deepStrictEqual(
        [
          editor?.document.uri.fsPath,
          editor?.document.isDirty,
          existsSync(path.join(homedir(), '~')),
          existsSync(underHome),
        ],
        [underHome, true, false, true],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-14 (c119-settings): picking Settings creates no file and shows no notification', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    rmSync(path.dirname(userFile), {recursive: true, force: true});
    const script = scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: 'Settings'},
      },
    ]);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      deepStrictEqual(
        [
          existsSync(userFile),
          script.record().filter(line => line.surface === 'notice').length,
        ],
        [false, 0],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-15 (c119-help): picking Help opens the documentation page about SSH configuration files, and no Microsoft address', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    rmSync(path.dirname(userFile), {recursive: true, force: true});
    const script = scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: 'Help'},
      },
    ]);
    const opened: string[] = [];
    const environment = vscode.env as unknown as {
      openExternal(uri: vscode.Uri): Promise<boolean>;
    };
    function recordOpen(uri: vscode.Uri): Promise<boolean> {
      opened.push(uri.toString());
      return Promise.resolve(true);
    }
    const original = environment.openExternal.bind(environment);
    environment.openExternal = recordOpen;
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      await waitUntil(
        () => opened.length > 0,
        'the Help row to open the documentation page',
        10_000,
      );
      deepStrictEqual(
        [
          opened,
          existsSync(userFile),
          script.record().filter(line => line.surface === 'notice').length,
        ],
        [
          [
            'https://github.com/remote-oss/remote/blob/main/docs/remote-ssh/ssh-config.md',
          ],
          false,
          0,
        ],
      );
    } finally {
      environment.openExternal = original;
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-16 (c119-escape): Escape in the picker creates nothing and opens nothing', async () => {
    const sshFolder = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolder, 'config');
    rmSync(sshFolder, {recursive: true, force: true});
    const before = vscode.window.activeTextEditor;
    const script = scriptFor([
      {surface: 'filePick', match: 'SSH configuration file', answer: 'dismiss'},
    ]);
    await commandsAfterActivation();
    await vscode.commands.executeCommand('opensshremotes.openConfigFile');
    deepStrictEqual(
      [
        existsSync(userFile),
        vscode.window.activeTextEditor,
        script.record().filter(line => line.surface === 'notice').length,
      ],
      [false, before, 0],
    );
  });

  it('F-2203 AC-21 (c119-refused-create): a user file that cannot be created refuses, creating nothing', async () => {
    const sshFolderPath = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolderPath, 'config');
    rmSync(sshFolderPath, {recursive: true, force: true});
    writeFileSync(sshFolderPath, 'a file, not a folder');
    const script = scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    const before = vscode.window.activeTextEditor;
    let rejected: unknown;
    await configFileSetting('');
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        rejected = error;
      }
      deepStrictEqual(
        [
          rejected !== undefined,
          existsSync(userFile),
          vscode.window.activeTextEditor,
          script.record().filter(line => line.surface === 'notice').length,
        ],
        [true, false, before, 0],
      );
    } finally {
      rmSync(sshFolderPath, {force: true});
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-25 (c119-indent): the template indentation follows the editor settings', async () => {
    const sshFolderPath = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolderPath, 'config');
    rmSync(sshFolderPath, {recursive: true, force: true});
    await clearDocumentOf(userFile);
    const lineOne =
      '# Read more about SSH config files: https://linux.die.net/man/5/ssh_config';
    const measured: unknown[] = [openEditorsOf(userFile), keptTextOf(userFile)];
    await configFileSetting('');
    try {
      await editorSetting('insertSpaces', false, async () => {
        await editorSetting('tabSize', 2, async () => {
          scriptFor([
            {
              surface: 'filePick',
              match: 'SSH configuration file',
              answer: {label: userFile},
            },
          ]);
          await vscode.commands.executeCommand('opensshremotes.openConfigFile');
          measured.push(
            vscode.window.activeTextEditor?.document.getText() ?? '',
          );
          await vscode.commands.executeCommand(
            'workbench.action.revertAndCloseActiveEditor',
          );
        });
      });
      rmSync(userFile, {force: true});
      await clearDocumentOf(userFile);
      await editorSetting('insertSpaces', true, async () => {
        await editorSetting('tabSize', 2, async () => {
          scriptFor([
            {
              surface: 'filePick',
              match: 'SSH configuration file',
              answer: {label: userFile},
            },
          ]);
          await vscode.commands.executeCommand('opensshremotes.openConfigFile');
          measured.push(
            vscode.window.activeTextEditor?.document.getText() ?? '',
          );
          await vscode.commands.executeCommand(
            'workbench.action.revertAndCloseActiveEditor',
          );
        });
      });
      deepStrictEqual(measured, [
        0,
        '',
        [lineOne, 'Host alias', '\t\tHostName hostname', '\t\tUser user'].join(
          '\n',
        ),
        [lineOne, 'Host alias', '    HostName hostname', '    User user'].join(
          '\n',
        ),
      ]);
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-27 (c119-stateless): opening a file through the command writes no setting and no stored state', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    mkdirSync(path.dirname(userFile), {recursive: true});
    writeFileSync(userFile, 'Host existing\n');
    await syncDocumentOf(userFile);
    const userData = process.env.HARNESS_USER_DATA ?? '';
    const settingsFile = path.join(userData, 'User', 'settings.json');
    const extensionStorage = path.join(userData, 'globalStorage');
    function snapshot(): unknown[] {
      return [
        existsSync(settingsFile)
          ? readFileSync(settingsFile, 'utf8')
          : undefined,
        existsSync(extensionStorage)
          ? readdirSync(extensionStorage)
              .filter(name => name.startsWith('remote-oss'))
              .sort()
          : [],
      ];
    }
    const closed = openEditorsOf(userFile);
    const before = snapshot();
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    await vscode.commands.executeCommand('opensshremotes.openConfigFile');
    await settle(500);
    deepStrictEqual([closed, ...snapshot()], [0, ...before]);
  });

  it('F-2203 AC-31 (c119-0755): a missing user file under a 0755 .ssh is created 0600, the folder keeping 0755', async () => {
    const sshFolderPath = path.join(homedir(), '.ssh');
    const userFile = path.join(sshFolderPath, 'config');
    rmSync(sshFolderPath, {recursive: true, force: true});
    mkdirSync(sshFolderPath);
    chmodSync(sshFolderPath, 0o755);
    await clearDocumentOf(userFile);
    const closed = openEditorsOf(userFile);
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: userFile},
      },
    ]);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      deepStrictEqual(
        [
          closed,
          statSync(userFile).mode & 0o777,
          statSync(sshFolderPath).mode & 0o777,
          readFileSync(userFile, 'utf8'),
        ],
        [0, 0o600, 0o755, ''],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });
});
