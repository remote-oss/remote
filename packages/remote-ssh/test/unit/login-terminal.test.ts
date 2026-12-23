import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {idleGroupLeader} from 'lib-host/testing/idle-leader';
import type * as vscode from 'vscode';
import {type Invocation, type TerminalEnd, windowsWrapperScript} from 'lib-ssh';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';
import {
  LOGIN_WRAPPER,
  loginTerminalsOf,
  nodeProcessPort,
  nodeStatusFiles,
  type StatusFiles,
} from '../../src/surfaces/login-terminal.ts';
import type {ProcessPort} from '../../src/surfaces/process-tree.ts';

const INVOCATION: Invocation = {
  program: 'ssh',
  arguments: ['-T', 'host'],
  environment: {TERM: 'dumb'},
};

const REASONS = {Unknown: 0, Shutdown: 1, Process: 2, User: 3, Extension: 4};

interface FakeTerminal {
  exitStatus: {code: number | undefined; reason: number} | undefined;
  sentTexts: Array<[string, boolean]>;
  shown: boolean[];
  disposals: number;
  processId: Promise<number | undefined>;
  sendText(text: string, addNewLine: boolean): void;
  show(preserveFocus: boolean): void;
  dispose(): void;
}

function fakeTerminal(): FakeTerminal {
  const terminal: FakeTerminal = {
    exitStatus: undefined,
    sentTexts: [],
    shown: [],
    disposals: 0,
    processId: Promise.resolve(undefined),
    sendText: (text, addNewLine) => {
      terminal.sentTexts.push([text, addNewLine]);
    },
    show: preserveFocus => {
      terminal.shown.push(preserveFocus);
    },
    dispose: () => {
      terminal.disposals++;
    },
  };
  return terminal;
}

function fakeEditor() {
  const dataListeners: Array<
    (event: {terminal: unknown; data: string}) => void
  > = [];
  const closeListeners: Array<(terminal: unknown) => void> = [];
  const created: Array<{hideFromUser: boolean} & Record<string, unknown>> = [];
  const terminal = fakeTerminal();
  const editor = {
    TerminalExitReason: REASONS,
    ['Uri']: {file: (path: string) => ({scheme: 'file', fsPath: path})},
    window: {
      onDidWriteTerminalData: (
        listener: (event: {terminal: unknown; data: string}) => void,
      ) => {
        dataListeners.push(listener);
        return {
          dispose: () =>
            dataListeners.splice(dataListeners.indexOf(listener), 1),
        };
      },
      onDidCloseTerminal: (listener: (closed: unknown) => void) => {
        closeListeners.push(listener);
        return {
          dispose: () =>
            closeListeners.splice(closeListeners.indexOf(listener), 1),
        };
      },
      createTerminal: (
        options: {hideFromUser: boolean} & Record<string, unknown>,
      ) => {
        created.push(options);
        return terminal;
      },
    },
  } as unknown as Pick<typeof vscode, 'window' | 'TerminalExitReason' | 'Uri'>;
  return {
    editor,
    terminal,
    created,
    write: (data: string, target: unknown = terminal) => {
      for (const listener of [...dataListeners]) {
        listener({terminal: target, data});
      }
    },
    close: (target: unknown = terminal) => {
      for (const listener of [...closeListeners]) {
        listener(target);
      }
    },
  };
}

function opened(reveal = false, processes?: ProcessPort) {
  const fake = fakeEditor();
  const session = loginTerminalsOf(
    fake.editor,
    '/home/a',
    undefined,
    processes,
  ).open(INVOCATION, 'install', reveal);
  const output: string[] = [];
  const ends: TerminalEnd[] = [];
  session.onOutput(text => output.push(text));
  session.onEnd(end => ends.push(end));
  return {...fake, session, output, ends};
}

describe('loginTerminalsOf (card ssh-18 table)', () => {
  it('F-2101 AC-30: creates a hidden terminal in the home folder with the invocation (F-2308 §16)', () => {
    deepStrictEqual(opened().created, [
      {
        name: 'install',
        shellPath: 'ssh',
        shellArgs: ['-T', 'host'],
        cwd: {scheme: 'file', fsPath: '/home/a'},
        env: {TERM: 'dumb'},
        hideFromUser: true,
      },
    ]);
  });

  it('#639: the terminal is a local one, whose folder is a file URI and not a text', () => {
    const [terminal] = opened().created;
    deepStrictEqual(
      [typeof terminal?.cwd, (terminal?.cwd as {scheme: string}).scheme],
      ['object', 'file'],
    );
  });

  it('F-2308 BR-2: a revealed terminal is not hidden', () => {
    deepStrictEqual(opened(true).created[0]?.hideFromUser, false);
  });

  it('F-2308 BR-2: a revealed terminal is shown once at the open', () => {
    deepStrictEqual(opened(true).terminal.shown, [false]);
  });

  it('F-2308 BR-4: a hidden terminal is not shown', () => {
    deepStrictEqual(opened().terminal.shown, []);
  });

  it('#299: output reaches the listener as plain text with its line ends normalised', () => {
    const made = opened();
    made.write('\x1b[0mok\r\n');
    deepStrictEqual(made.output, ['ok\n']);
  });

  it('F-2308: output of another terminal is ignored', () => {
    const made = opened();
    made.write('other', {});
    deepStrictEqual(made.output, []);
  });

  it('#299: a piece with no plain text delivers nothing', () => {
    const made = opened();
    made.write('\x1b[0m');
    deepStrictEqual(made.output, []);
  });

  it('F-2308: the end after output tells the exit code and reason', () => {
    const made = opened();
    made.write('x');
    made.terminal.exitStatus = {code: 0, reason: REASONS.Process};
    made.close();
    deepStrictEqual(made.ends, [{code: 0, reason: 'process', hadOutput: true}]);
  });

  it('F-2308 7.E7: an end with no code, no output and an unknown reason', () => {
    const made = opened();
    made.terminal.exitStatus = {code: undefined, reason: REASONS.Unknown};
    made.close();
    deepStrictEqual(made.ends, [
      {code: undefined, reason: 'unknown', hadOutput: false},
    ]);
  });

  const reasons: Array<[number, TerminalEnd['reason']]> = [
    [REASONS.Shutdown, 'shutdown'],
    [REASONS.User, 'user'],
    [REASONS.Extension, 'extension'],
  ];
  for (const [reason, name] of reasons) {
    it(`F-2308: exit reason ${String(reason)} is ${name}`, () => {
      const made = opened();
      made.terminal.exitStatus = {code: undefined, reason};
      made.close();
      deepStrictEqual(made.ends[0]?.reason, name);
    });
  }

  it('F-2308: an end with no exit status is unknown', () => {
    const made = opened();
    made.close();
    deepStrictEqual(made.ends, [
      {code: undefined, reason: 'unknown', hadOutput: false},
    ]);
  });

  it('F-2308: the close of another terminal is ignored', () => {
    const made = opened();
    made.close({});
    deepStrictEqual(made.ends, []);
  });

  it('F-2308: no output is delivered after the close', () => {
    const made = opened();
    made.close();
    made.write('late');
    deepStrictEqual(made.output, []);
  });

  it('F-2308: a listener registered after the end is called at once', () => {
    const made = opened();
    made.close();
    const late: TerminalEnd[] = [];
    made.session.onEnd(end => late.push(end));
    deepStrictEqual(late, made.ends);
  });

  it('F-2308 BR-6: send writes the text without a line end', () => {
    const made = opened();
    made.session.send('pw\r');
    deepStrictEqual(made.terminal.sentTexts, [['pw\r', false]]);
  });

  it('F-2308 BR-2: reveal shows the terminal with focus', () => {
    const made = opened();
    made.session.reveal();
    deepStrictEqual(made.terminal.shown, [false]);
  });

  it('F-2308: disposing twice disposes the terminal once', () => {
    const made = opened();
    made.session.dispose();
    made.session.dispose();
    deepStrictEqual(made.terminal.disposals, 1);
  });

  it('F-2310 AC-10 (card #5919): the processes under the terminal’s own, which the question recorded, are ended through the port', async () => {
    const ended: number[] = [];
    const made = opened(false, {
      list: () =>
        Promise.resolve([
          {processId: 7, parentId: 1, created: 'a'},
          {processId: 8, parentId: 7, created: 'b'},
        ]),
      end: processId => {
        ended.push(processId);
      },
    });
    made.terminal.processId = Promise.resolve(7);
    made.session.recordProcesses();
    deepStrictEqual(
      [await made.session.endRecorded(), ended],
      [undefined, [8]],
    );
  });

  it('F-2310 AC-10 (card #5919): the machine’s port ends the process it is given', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const {leader, exited} = idleGroupLeader();
    nodeProcessPort('win32')?.end(leader.pid ?? 0);
    await exited;
    deepStrictEqual(leader.signalCode, 'SIGTERM');
  });

  it('F-2310 AC-10 (card #5919): the machine has a port on Windows only', () => {
    deepStrictEqual(
      [
        nodeProcessPort('linux'),
        nodeProcessPort('darwin'),
        typeof nodeProcessPort('win32')?.list,
      ],
      [undefined, undefined, 'function'],
    );
  });

  it('#2664: disposing ends the process group of the terminal’s process', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const {leader, exited} = idleGroupLeader();
    const made = opened();
    made.terminal.processId = Promise.resolve(leader.pid);
    made.session.dispose();
    await exited;
    deepStrictEqual(leader.signalCode, 'SIGTERM');
  });
});

describe('the status of a login terminal’s ssh (card #3820: no exit alert)', () => {
  /** Status files that give `/run/s/status` and hold `written` for it, and tell what was taken. */
  function fileOf(written: number | undefined) {
    const taken: string[] = [];
    const files: StatusFiles = {
      create: () => '/run/s/status',
      take: file => {
        taken.push(file);
        return written;
      },
      wrap: (file, invocation) =>
        nodeStatusFiles('linux').wrap(file, invocation),
    };
    return {files, taken};
  }

  function openedWith(files: StatusFiles) {
    const fake = fakeEditor();
    const session = loginTerminalsOf(fake.editor, '/home/a', files).open(
      INVOCATION,
      'install',
      false,
    );
    const ends: TerminalEnd[] = [];
    session.onEnd(end => ends.push(end));
    return {...fake, ends};
  }

  it('runs ssh under a POSIX shell that writes its status to the file and exits 0, so that the editor shows no exit alert', () => {
    const {created} = openedWith(fileOf(undefined).files);
    deepStrictEqual(
      [created[0]?.shellPath, created[0]?.shellArgs],
      [
        '/bin/sh',
        ['-c', LOGIN_WRAPPER, 'sh', '/run/s/status', 'ssh', '-T', 'host'],
      ],
    );
  });

  it('ends with the status the file holds, not the shell’s own exit code', () => {
    const {files, taken} = fileOf(255);
    const opening = openedWith(files);
    opening.terminal.exitStatus = {code: 0, reason: REASONS.Process};
    opening.close();
    deepStrictEqual(
      [opening.ends.map(end => [end.code, end.reason]), taken],
      [[[255, 'process']], ['/run/s/status']],
    );
  });

  it('ends with the exit status of the terminal when the file holds none, as when the user closes the terminal, and still takes the file', () => {
    const {files, taken} = fileOf(undefined);
    const opening = openedWith(files);
    opening.terminal.exitStatus = {code: undefined, reason: REASONS.User};
    opening.close();
    deepStrictEqual(
      [opening.ends.map(end => [end.code, end.reason]), taken],
      [[[undefined, 'user']], ['/run/s/status']],
    );
  });

  it('runs PowerShell on an encoded script on Windows, with the arguments of ssh in a JSON file beside the status file and the environment as it was', () => {
    const fake = fakeEditor();
    const files = nodeStatusFiles('win32', {SystemRoot: 'D:\\WinNT'});
    const status = files.create() ?? '';
    const command = files.wrap(status, INVOCATION);
    const argvFile = join(dirname(status), 'argv.json');
    deepStrictEqual(
      [
        command.shellPath,
        command.shellArgs.slice(0, 3),
        Buffer.from(command.shellArgs[3] ?? '', 'base64').toString('utf16le'),
        JSON.parse(readFileSync(argvFile, 'utf8')) as unknown,
        command.environment,
        fake.created,
      ],
      [
        'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand'],
        windowsWrapperScript(argvFile, status),
        ['ssh', '-T', 'host'],
        {},
        [],
      ],
    );
    files.take(status);
  });

  it('runs ssh as the terminal’s own process where the editor gives no status files', () => {
    deepStrictEqual(opened().created[0]?.shellPath, 'ssh');
  });

  it('keeps the status in a private file of the temporary folder: written by the wrapper, read once and gone', () => {
    const files = nodeStatusFiles('linux');
    const file = files.create() ?? '';
    writeFileSync(file, '255');
    deepStrictEqual(
      [files.take(file), existsSync(file), files.take(file)],
      [255, false, undefined],
    );
  });

  it('reads no status from a file that holds none or a text that is no number', () => {
    const files = nodeStatusFiles('linux');
    const empty = files.create() ?? '';
    const garbled = files.create() ?? '';
    writeFileSync(garbled, 'x');
    deepStrictEqual(
      [files.take(empty), files.take(garbled)],
      [undefined, undefined],
    );
  });
});

describePosixClientPaths(
  'the wrapper of a login terminal’s ssh (card #3820)',
  () => {
    it('runs the wrapper with the status of ssh: 255 for a failing command, 0 for a good one, the arguments unchanged', () => {
      const files = nodeStatusFiles('linux');
      function statusOf(program: string, programArguments: string[]) {
        const file = files.create() ?? '';
        execFileSync('/bin/sh', [
          '-c',
          LOGIN_WRAPPER,
          'sh',
          file,
          program,
          ...programArguments,
        ]);
        return files.take(file);
      }
      deepStrictEqual(
        [
          statusOf('/bin/sh', ['-c', 'exit 255']),
          statusOf('/bin/sh', ['-c', 'exit "$0"', '7']),
          statusOf('/bin/echo', ['a b', '$HOME']),
        ],
        [255, 7, 0],
      );
    });
  },
);
