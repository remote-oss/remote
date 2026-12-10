import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {scriptFor, type RecordLine} from '../suite-local/script.ts';
import {
  commandsAfterActivation,
  configFileSetting,
  editorSetting,
  HARNESS_CONFIG,
  TEMPLATE,
} from './config-file-command.ts';

/** The file pick's recorded line, or nothing when the pick was not asked. */
function filePickLine(record: RecordLine[]) {
  return record.find(line => line.surface === 'filePick');
}

/** Creates this run's signal file: a held script entry that names it answers from then on. */
function signal(name: string): void {
  const folder = process.env.REMOTE_OSS_ACCEPTANCE_SIGNALS ?? '';
  if (folder === '') {
    throw new Error(
      'REMOTE_OSS_ACCEPTANCE_SIGNALS is not set; run the tests with the harness',
    );
  }
  mkdirSync(folder, {recursive: true});
  writeFileSync(path.join(folder, name), '');
}

describe('Remote - SSH, activated in the editor', () => {
  it('#140: the connect is registered: the details command the progress links to exists', async () => {
    deepStrictEqual(
      (await commandsAfterActivation()).includes('opensshremotes.showDetails'),
      true,
    );
  });

  it('Open Web UI is served once the connect is registered (F-2002)', async () => {
    deepStrictEqual(
      (await commandsAfterActivation()).includes('opensshremotes.openWebUI'),
      true,
    );
  });

  it('F-2203.AC-1: Open SSH Configuration File is served, and it runs (#397)', async () => {
    const commands = await commandsAfterActivation();
    const script = scriptFor([
      {surface: 'filePick', match: 'SSH configuration file', answer: 'dismiss'},
    ]);
    await vscode.commands.executeCommand('opensshremotes.openConfigFile');
    deepStrictEqual(
      [
        commands.includes('opensshremotes.openConfigFile'),
        filePickLine(script.record()) !== undefined,
      ],
      [true, true],
    );
  });

  it('F-2203 AC-2 (c119-select): with no configured file the picker gives the four rows, the user file first', async () => {
    const userFile = path.join(homedir(), '.ssh', 'config');
    const script = scriptFor([
      {surface: 'filePick', match: 'SSH configuration file', answer: 'dismiss'},
    ]);
    await commandsAfterActivation();
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const line = filePickLine(script.record());
      deepStrictEqual(
        [line?.question, line?.items],
        [
          'Select SSH configuration file to update',
          [userFile, '/etc/ssh/ssh_config', 'Settings', 'Help'],
        ],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-10 (c119-system): the existing system file opens, and nothing is written', async () => {
    const systemFile = '/etc/ssh/ssh_config';
    const before = readFileSync(systemFile, 'utf8');
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: systemFile},
      },
    ]);
    await configFileSetting('');
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const editor = vscode.window.activeTextEditor;
      deepStrictEqual(
        [
          editor?.document.uri.fsPath,
          editor?.document.isDirty,
          readFileSync(systemFile, 'utf8'),
        ],
        [systemFile, false, before],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-11 (c119-custom): a configured value is the one file row as written, and a change is used on the next run', async () => {
    const runFolder = process.env.HARNESS_RUN_FOLDER ?? tmpdir();
    const firstValue = path.join(runFolder, 'c119-11a');
    const secondValue = '~/c119-11b';
    const script = scriptFor([
      {surface: 'filePick', match: 'SSH configuration file', answer: 'dismiss'},
    ]);
    await commandsAfterActivation();
    await configFileSetting(firstValue);
    try {
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      await configFileSetting(secondValue);
      await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      const [first, second] = script
        .record()
        .filter(line => line.surface === 'filePick');
      deepStrictEqual(
        [first?.question, first?.items, second?.question, second?.items],
        [
          'Edit custom SSH configuration file',
          [firstValue, 'Settings', 'Help'],
          'Edit custom SSH configuration file',
          [secondValue, 'Settings', 'Help'],
        ],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-12 (c119-create): a configured file in missing folders is created with the process defaults, and opens with the template, dirty', async () => {
    const runFolder = process.env.HARNESS_RUN_FOLDER ?? tmpdir();
    const value = path.join(runFolder, 'c119-12', 'cfg');
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
    ]);
    await configFileSetting(value);
    try {
      await editorSetting('insertSpaces', true, async () => {
        await editorSetting('tabSize', 4, async () => {
          await vscode.commands.executeCommand('opensshremotes.openConfigFile');
          const editor = vscode.window.activeTextEditor;
          deepStrictEqual(
            [
              editor?.document.uri.fsPath,
              editor?.document.isDirty,
              editor?.document.getText(),
              statSync(value).size,
              statSync(path.dirname(value)).mode & 0o777,
              statSync(value).mode & 0o777,
            ],
            [value, true, TEMPLATE, 0, 0o755, 0o644],
          );
        });
      });
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-22 (c119-unreadable): an unreadable picked file opens nothing, and the file is unchanged', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'c119-')), 'cfg');
    const content = 'Host locked\n';
    writeFileSync(file, content);
    chmodSync(file, 0o000);
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: file},
      },
    ]);
    const before = vscode.window.activeTextEditor;
    let rejected: unknown;
    await configFileSetting(file);
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        rejected = error;
      }
      deepStrictEqual(
        [
          rejected !== undefined,
          vscode.window.activeTextEditor,
          statSync(file).mode & 0o777,
          statSync(file).size,
        ],
        [true, before, 0o000, content.length],
      );
    } finally {
      chmodSync(file, 0o644);
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-23 (c119-relative): a relative configured value creates nothing, and the command keeps refusing', async () => {
    const value = 'relcfg/rel_config';
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
    ]);
    const runFolder = process.env.HARNESS_RUN_FOLDER ?? tmpdir();
    let first: unknown;
    let second: unknown;
    await configFileSetting(value);
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        first = error;
      }
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        second = error;
      }
      deepStrictEqual(
        [
          first !== undefined,
          second !== undefined,
          existsSync(path.join(homedir(), 'relcfg')),
          existsSync(path.join(runFolder, 'relcfg')),
          existsSync(path.join(process.cwd(), 'relcfg')),
        ],
        [true, true, false, false, false],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-24 (c119-directory): a picked directory opens no editor and creates nothing', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'c119-24-'));
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: folder},
      },
    ]);
    const before = vscode.window.activeTextEditor;
    let rejected: unknown;
    await configFileSetting(folder);
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        rejected = error;
      }
      deepStrictEqual(
        [
          rejected !== undefined,
          vscode.window.activeTextEditor,
          readdirSync(folder),
        ],
        [true, before, []],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-28 (c119-held): the picker stays open until its answer arrives', async () => {
    scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: 'dismiss',
        after: 'c119-28',
      },
    ]);
    await configFileSetting('');
    try {
      const pending = vscode.commands.executeCommand(
        'opensshremotes.openConfigFile',
      );
      const answered = await Promise.race([
        pending.then(() => true),
        new Promise(resolve => {
          setTimeout(() => {
            resolve(false);
          }, 5000);
        }),
      ]);
      signal('c119-28');
      await pending;
      deepStrictEqual(answered, false);
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-30 (c119-eacces): a file that cannot be created refuses with EACCES, creating nothing', async () => {
    const value = '/etc/c119-30/cfg';
    const script = scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
    ]);
    const before = vscode.window.activeTextEditor;
    let rejected: unknown;
    await configFileSetting(value);
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        rejected = error;
      }
      deepStrictEqual(
        [
          rejected !== undefined,
          /eacces|permission/i.test(String(rejected)),
          // windows-form: a path on the SSH host the row checks, which is a Linux host whatever the client is
          existsSync('/etc/c119-30'),
          vscode.window.activeTextEditor,
          script.record().filter(line => line.surface === 'notice').length,
        ],
        [true, true, false, before, 0],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('F-2203 AC-32 (c119-reject-message): a relative configured value is refused naming the setting and quoting the value', async () => {
    const value = 'relcfg/rel_config';
    const script = scriptFor([
      {
        surface: 'filePick',
        match: 'SSH configuration file',
        answer: {label: value},
      },
    ]);
    const runFolder = process.env.HARNESS_RUN_FOLDER ?? tmpdir();
    let rejected: unknown;
    await configFileSetting(value);
    try {
      try {
        await vscode.commands.executeCommand('opensshremotes.openConfigFile');
      } catch (error) {
        rejected = error;
      }
      deepStrictEqual(
        [
          String(rejected),
          existsSync(path.join(homedir(), value)),
          existsSync(path.join(runFolder, value)),
          script.record().filter(line => line.surface === 'notice').length,
        ],
        [
          `Error: remote.SSH.configFile must be an absolute path or start with ~/: "${value}"`,
          false,
          false,
          0,
        ],
      );
    } finally {
      await configFileSetting(HARNESS_CONFIG);
    }
  });

  it('the help commands are served (F-2004)', async () => {
    deepStrictEqual(
      (await commandsAfterActivation()).includes('opensshremotes.getHelp'),
      true,
    );
  });
});
