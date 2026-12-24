import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, rmSync, writeFileSync} from 'node:fs';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';
import {
  argumentsFileText,
  LOGIN_TERMINAL_SCRIPT,
  windowsLoginTerminalCommand,
} from '../../src/terminal/windows-login-script.ts';
import {
  runWrapper,
  runWrapperOver,
  spawnWrapper,
  WRAPPER_SHAPES,
  wrapperFiles,
} from '../../src/testing/wrapper-probe.ts';

describe('the Windows login terminal’s script, run under Node (card #5971)', function () {
  this.timeout(60_000);

  for (const [label, shape] of WRAPPER_SHAPES) {
    it(`gives the program ${label} as they were, byte for byte, writes its status 7 and exits 0, with the editor’s run-as-Node variable left out of the program’s environment`, () => {
      deepStrictEqual(runWrapper(shape, 7), {
        received: shape,
        variables: [],
        status: '7',
        error: null,
        exit: 0,
      });
    });
  }

  it('writes the status 0, 7 and 255 of a program, and runs it with no arguments (c5971-wrapper-statuses)', () => {
    deepStrictEqual(
      [0, 7, 255].map(code => runWrapper([], code).status),
      ['0', '7', '255'],
    );
  });

  it('runs from files whose folder has a space and a non-ASCII letter in its name, which the command gives as one argument each (c5971-wrapper-paths)', () => {
    const folderName = 'wrapper é ü dir-';
    const files = wrapperFiles(3, folderName);
    try {
      writeFileSync(
        files.argv,
        argumentsFileText([process.execPath, files.probe, 'x y']),
        'utf8',
      );
      const exit = spawnWrapper(files);
      deepStrictEqual(
        [
          files.folder.includes(folderName),
          files.folder.includes(' '),
          exit,
          existsSync(files.status),
          existsSync(files.seen),
        ],
        [true, true, 0, true, true],
      );
    } finally {
      rmSync(files.folder, {recursive: true, force: true});
    }
  });

  for (const [label, damaged] of [
    [
      'cut short, with no NUL after its last argument',
      (text: string) => text.slice(0, -1),
    ],
    ['empty', () => ''],
  ] as const) {
    it(`starts no program and writes 127 with the error and exits 0 when the argument file is ${label} (c5971-file-damaged)`, () => {
      deepStrictEqual(runWrapper(['x'], 0, damaged), {
        received: null,
        variables: null,
        status: '127',
        error: 'the argument file is empty or cut short',
        exit: 0,
      });
    });
  }

  it('writes 127 and the error and exits 0 when the program cannot be started', () => {
    const {status, error, exit} = runWrapperOver([
      'no-such-program-here',
      '-T',
    ]);
    deepStrictEqual(
      [status, error?.includes('no-such-program-here'), exit],
      ['127', true, 0],
    );
  });

  it('ignores SIGINT and SIGBREAK, which the console’s Ctrl+C and Ctrl+Break reach it as, so that it still waits for the program and writes its status (c5971-wrapper-handlers)', () => {
    deepStrictEqual(
      ["process.on('SIGINT'", "process.on('SIGBREAK'"].map(handler =>
        LOGIN_TERMINAL_SCRIPT.includes(handler),
      ),
      [true, true],
    );
  });

  describePosixClientPaths('an interrupt', () => {
    it('still waits for the program and writes its status after an interrupt, which the console gives to both (c5971-wrapper-interrupt)', async () => {
      const files = wrapperFiles(5);
      try {
        writeFileSync(
          files.argv,
          argumentsFileText([process.execPath, files.probe]),
          'utf8',
        );
        const command = windowsLoginTerminalCommand(
          files.script,
          files.status,
          files.argv,
        );
        const child = spawn(command.shellPath, command.shellArgs, {
          env: {...process.env, ...command.environment, PROBE_WAIT: '1500'},
        });
        const ended = new Promise<number | null>(resolve => {
          child.on('exit', code => {
            resolve(code);
          });
        });
        while (!existsSync(files.seen)) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        child.kill('SIGINT');
        deepStrictEqual([await ended, existsSync(files.status)], [0, true]);
      } finally {
        rmSync(files.folder, {recursive: true, force: true});
      }
    });
  });
});

describe('the Windows login terminal’s command and argument file (card #5971)', () => {
  it('runs the given executable as Node on the script, the status file and the argument file, one argument each, and nothing else (c5971-nul-command)', () => {
    deepStrictEqual(
      [
        windowsLoginTerminalCommand(
          'C:\\a b\\s.cjs',
          'C:\\é\\status',
          'C:\\é\\argv.nul',
          'C:\\Editor\\Code.exe',
        ),
        windowsLoginTerminalCommand('s', 't', 'a').shellPath ===
          process.execPath,
      ],
      [
        {
          shellPath: 'C:\\Editor\\Code.exe',
          shellArgs: ['C:\\a b\\s.cjs', 'C:\\é\\status', 'C:\\é\\argv.nul'],
          environment: {ELECTRON_RUN_AS_NODE: '1'},
        },
        true,
      ],
    );
  });

  it('writes each argument followed by a NUL, the program first, and nothing for no argument, and refuses a NUL inside one (c5971-nul-text)', () => {
    let refusal = '';
    try {
      argumentsFileText(['ssh', 'a\0b']);
    } catch (error) {
      refusal = error instanceof Error ? error.message : '';
    }
    deepStrictEqual(
      [
        argumentsFileText(['ssh']),
        argumentsFileText(['ssh', '', 'x y', '']),
        argumentsFileText([]),
        refusal,
      ],
      [
        'ssh\0',
        'ssh\0\0x y\0\0',
        '',
        'an argument of ssh holds a NUL, which a Windows command line cannot carry',
      ],
    );
  });
});
