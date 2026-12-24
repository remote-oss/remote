import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {Scheduler} from 'lib-helper';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {idleGroupLeader} from 'lib-host/testing/idle-leader';
import type * as vscode from 'vscode';
import {
  type Invocation,
  LOGIN_TERMINAL_SCRIPT,
  type TerminalEnd,
} from 'lib-ssh';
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

function opened(
  reveal = false,
  processes?: ProcessPort,
  files?: StatusFiles,
  scheduler?: Scheduler,
) {
  const fake = fakeEditor();
  const session = loginTerminalsOf(
    fake.editor,
    '/home/a',
    files,
    processes,
    scheduler,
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
      watch: () => ({dispose: () => undefined}),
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

  it('runs the editor’s own executable as Node on a constant script beside the status file on Windows, with the arguments of ssh in a file of NUL-ended text, the three paths one argument each, and the environment as it was plus the run-as-Node variable', () => {
    const fake = fakeEditor();
    const files = nodeStatusFiles('win32');
    const status = files.create() ?? '';
    const command = files.wrap(status, INVOCATION);
    const argvFile = join(dirname(status), 'argv.nul');
    const scriptFile = join(dirname(status), 'login-terminal.cjs');
    deepStrictEqual(
      [
        command.shellPath === process.execPath,
        command.shellArgs,
        readFileSync(scriptFile, 'utf8') === LOGIN_TERMINAL_SCRIPT,
        readFileSync(argvFile, 'utf8'),
        command.environment,
        fake.created,
      ],
      [
        true,
        [scriptFile, status, argvFile],
        true,
        'ssh\0-T\0host\0',
        {ELECTRON_RUN_AS_NODE: '1'},
        [],
      ],
    );
    files.take(status);
  });

  it('refuses an argument that holds a NUL before it writes a file or starts a terminal, since no Windows command line carries one (c5971-nul-refused)', () => {
    const fake = fakeEditor();
    const files = nodeStatusFiles('win32');
    const status = files.create() ?? '';
    const argvFile = join(dirname(status), 'argv.nul');
    let refusal = '';
    try {
      files.wrap(status, {...INVOCATION, arguments: ['-o', 'a\0b']});
    } catch (error) {
      refusal = error instanceof Error ? error.message : '';
    }
    deepStrictEqual(
      [refusal, existsSync(argvFile), fake.created],
      [
        'an argument of ssh holds a NUL, which a Windows command line cannot carry',
        false,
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

describe('the end of a login terminal on the status file (card #5971)', () => {
  /** Status files whose watch hands its `onStatus` to the row, and that tell what was taken and what stopped. */
  function watched(onTake: () => void = () => undefined) {
    const taken: string[] = [];
    const log: {onStatus: Array<(status: number) => void>; stopped: number} = {
      onStatus: [],
      stopped: 0,
    };
    const files: StatusFiles = {
      create: () => '/run/s/status',
      take: file => {
        taken.push(file);
        onTake();
        return 255;
      },
      watch: (file, onStatus) => {
        log.onStatus.push(onStatus);
        return {
          dispose: () => {
            log.stopped++;
          },
        };
      },
      wrap: (file, invocation) =>
        nodeStatusFiles('linux').wrap(file, invocation),
    };
    const clock = new FakeClock();
    return {
      ...opened(false, undefined, files, clock.scheduler()),
      clock,
      taken,
      log,
    };
  }

  it('F-2109 AC-5 (c5971-status-settles): a status written before the terminal’s close ends the step with it, reason process, once the output has been quiet for 100 ms; the close that follows changes nothing', () => {
    const made = watched();
    made.write('ssh: failed\n');
    made.log.onStatus[0]?.(255);
    made.clock.advance(99);
    const early = made.ends.length;
    made.clock.advance(1);
    const settled = [...made.ends];
    made.terminal.exitStatus = {code: 0, reason: REASONS.User};
    made.close();
    deepStrictEqual(
      {
        early,
        settled,
        ends: made.ends,
        taken: made.taken,
        stopped: made.log.stopped,
      },
      {
        early: 0,
        settled: [{code: 255, reason: 'process', hadOutput: true}],
        ends: [{code: 255, reason: 'process', hadOutput: true}],
        taken: ['/run/s/status'],
        stopped: 1,
      },
    );
  });

  it('F-2109 AC-5 (c5971-quiet-window): a line that arrives 60 ms after the status is read before the end, and a line after the end is not', () => {
    const made = watched();
    made.log.onStatus[0]?.(255);
    made.clock.advance(60);
    made.write('last line\n');
    made.clock.advance(99);
    const waiting = made.ends.length;
    made.clock.advance(1);
    made.write('too late\n');
    deepStrictEqual(
      {waiting, output: made.output, ends: made.ends.map(end => end.code)},
      {waiting: 0, output: ['last line\n'], ends: [255]},
    );
  });

  it('F-2109 AC-5 (c5971-close-first): a close before any status ends as before, with the written status or the editor’s code, and a status read after it changes nothing', () => {
    const made = watched();
    made.terminal.exitStatus = {code: 7, reason: REASONS.User};
    made.close();
    made.log.onStatus[0]?.(0);
    made.clock.advance(1000);
    deepStrictEqual(
      {ends: made.ends, taken: made.taken, stopped: made.log.stopped},
      {
        ends: [{code: 255, reason: 'user', hadOutput: false}],
        taken: ['/run/s/status'],
        stopped: 1,
      },
    );
  });

  it('F-2109 AC-5 (c5971-close-first): a close during the quiet window ends the step and the timer no longer ends it', () => {
    const made = watched();
    made.log.onStatus[0]?.(0);
    made.terminal.exitStatus = {code: 0, reason: REASONS.Process};
    made.close();
    made.clock.advance(1000);
    deepStrictEqual(
      {ends: made.ends.map(end => end.code), taken: made.taken},
      {ends: [255], taken: ['/run/s/status']},
    );
  });

  it('F-2109 AC-5 (c5971-poll): the status written to the file reaches onStatus by the poll within 200 ms where the folder’s watch never fires; an empty file is none and a later 0 is one', async () => {
    const files = nodeStatusFiles('win32', () => ({
      close: () => undefined,
    }));
    const file = files.create() ?? '';
    const seen: number[] = [];
    const watching = files.watch(file, status => {
      seen.push(status);
    });
    writeFileSync(file, '');
    await new Promise(resolve => setTimeout(resolve, 200));
    const empty = [...seen];
    writeFileSync(file, '0');
    await new Promise(resolve => setTimeout(resolve, 200));
    const written = [...seen];
    await new Promise(resolve => setTimeout(resolve, 200));
    watching.dispose();
    files.take(file);
    deepStrictEqual(
      {empty, written, later: seen},
      {empty: [], written: [0], later: [0]},
    );
  });

  it('F-2109 AC-5 (c5971-close-first): a take that throws at the end on the status leaves nothing subscribed, so the close that follows ends nothing again and takes nothing', () => {
    const made = watched(() => {
      throw new Error('the folder cannot be removed');
    });
    made.log.onStatus[0]?.(255);
    let thrown: unknown;
    try {
      made.clock.advance(100);
    } catch (error) {
      thrown = error;
    }
    made.close();
    deepStrictEqual(
      {
        thrown: (thrown as Error).message,
        ends: made.ends.map(end => end.code),
        taken: made.taken,
        stopped: made.log.stopped,
      },
      {
        thrown: 'the folder cannot be removed',
        ends: [255],
        taken: ['/run/s/status'],
        stopped: 1,
      },
    );
  });

  it('F-2109 AC-5: disposing the session during the quiet window stops the watch and the timer, and nothing ends', () => {
    const made = watched();
    made.log.onStatus[0]?.(255);
    made.session.dispose();
    made.clock.advance(1000);
    deepStrictEqual(
      {ends: made.ends, stopped: made.log.stopped, taken: made.taken},
      {ends: [], stopped: 1, taken: []},
    );
  });

  it('F-2109 AC-5: the watch of a folder’s change reads the file at once, and stops with its disposer', () => {
    let changed: (() => void) | undefined;
    let closed = 0;
    const files = nodeStatusFiles('win32', (folder, listener) => {
      changed = listener;
      return {
        close: () => {
          closed++;
        },
      };
    });
    const file = files.create() ?? '';
    const seen: number[] = [];
    files.watch(file, status => {
      seen.push(status);
    });
    changed?.();
    writeFileSync(file, '255');
    changed?.();
    changed?.();
    files.take(file);
    deepStrictEqual({seen, closed}, {seen: [255], closed: 1});
  });

  /** The statuses `files` hands to a watch of a new file in the 150 ms after 255 is written to it. */
  async function seenAfterWrite(files: StatusFiles): Promise<number[]> {
    const file = files.create() ?? '';
    const seen: number[] = [];
    const watching = files.watch(file, status => {
      seen.push(status);
    });
    writeFileSync(file, '255');
    await new Promise(resolve => setTimeout(resolve, 150));
    watching.dispose();
    files.take(file);
    return seen;
  }

  it('F-2109 AC-5: the watch of the folder the editor’s file system gives reads the file when it is written', async () => {
    deepStrictEqual(await seenAfterWrite(nodeStatusFiles('win32')), [255]);
  });

  it('F-2109 AC-5: on a client that is not Windows the watch never calls and its disposer does nothing', async () => {
    deepStrictEqual(await seenAfterWrite(nodeStatusFiles('linux')), []);
  });
});

describePosixClientPaths('the machine’s process port (card #5919)', () => {
  it('F-2310 AC-10: the port ends the process it is given', async () => {
    const {leader, exited} = idleGroupLeader();
    nodeProcessPort('win32')?.end(leader.pid ?? 0);
    await exited;
    deepStrictEqual(leader.signalCode, 'SIGTERM');
  });
});
