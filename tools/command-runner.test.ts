import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {
  type CommandRunner,
  linuxDaemonAnswers,
  runCommand,
  spawnedCommandOf,
} from './command-runner.ts';

/** The editor's command-line wrapper on a Windows runner, and the arguments of one install. */
const WINDOWS_CLI = 'D:\\a\\remote\\.vscode-test\\bin\\codium-insiders.cmd';
const INSTALL = [
  '--extensions-dir=C:\\Temp\\run 1\\extensions',
  '--install-extension',
  'C:\\Temp\\run 1\\remote-ssh-0.1.0.vsix',
];

describe('the command runner', () => {
  it('#2350: a Windows batch file runs through cmd.exe, every word quoted, the line passed as it is', () => {
    deepStrictEqual(spawnedCommandOf(WINDOWS_CLI, INSTALL, 'win32'), {
      file: 'cmd.exe',
      fileArguments: [
        '/d',
        '/s',
        '/c',
        '""D:\\a\\remote\\.vscode-test\\bin\\codium-insiders.cmd" "--extensions-dir=C:\\Temp\\run 1\\extensions" "--install-extension" "C:\\Temp\\run 1\\remote-ssh-0.1.0.vsix""',
      ],
      verbatim: true,
    });
  });

  it('#2350: a batch file is known by its extension in any case', () => {
    deepStrictEqual(
      ['C:\\tools\\RUN.BAT', 'C:\\tools\\code.Cmd'].map(
        program => spawnedCommandOf(program, [], 'win32').file,
      ),
      ['cmd.exe', 'cmd.exe'],
    );
  });

  it('#2350: any other program, and any program off Windows, starts as it is', () => {
    deepStrictEqual(
      [
        spawnedCommandOf(
          'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
          ['-V'],
          'win32',
        ),
        spawnedCommandOf('/editor/bin/codium-insiders.cmd', ['-v'], 'linux'),
      ],
      [
        {
          file: 'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
          fileArguments: ['-V'],
          verbatim: false,
        },
        {
          file: '/editor/bin/codium-insiders.cmd',
          fileArguments: ['-v'],
          verbatim: false,
        },
      ],
    );
  });

  it('#2350: a word that cmd.exe would change is refused, not passed changed', () => {
    throws(() => spawnedCommandOf(WINDOWS_CLI, ['--label=100%'], 'win32'), {
      message: `cmd.exe can't pass --label=100% to ${WINDOWS_CLI} unchanged`,
    });
  });

  it('#2350: a program that does not start gives status 1 and its error', () => {
    deepStrictEqual(runCommand('/nonexistent/program', []), {
      status: 1,
      stdout: '',
      stderr: 'spawnSync /nonexistent/program ENOENT',
    });
  });

  it('#4062: a started command reads no stdin: its file descriptor 0 is the null device', () => {
    const result = runCommand(process.execPath, [
      '-e',
      'process.stdout.write(String(require("node:fs").fstatSync(0).isCharacterDevice()))',
    ]);
    strictEqual(result.stdout, 'true');
  });

  it('#4172: a command that has not ended by its timeout is killed and answers as a failure, within a bound, keeping what it wrote', () => {
    const began = Date.now();
    const result = runCommand(
      process.execPath,
      [
        '-e',
        'process.stdout.write("wrote before the kill"); setTimeout(() => undefined, 6000)',
      ],
      300,
    );
    deepStrictEqual(
      [
        result.status,
        result.timedOut,
        result.stdout,
        result.stderr,
        Date.now() - began < 4000,
      ],
      [1, true, 'wrote before the kill', '', true],
    );
  });

  (process.platform === 'linux' ? it : it.skip)(
    '(linux) a program a signal killed answers with no status and no timeout named, keeping what it wrote',
    () => {
      const result = runCommand(process.execPath, [
        '-e',
        'process.stdout.write("wrote before the signal"); process.kill(process.pid, "SIGTERM")',
      ]);
      deepStrictEqual(
        [result.status, result.timedOut, result.stdout, result.stderr],
        [null, undefined, 'wrote before the signal', ''],
      );
    },
  );

  it('linuxDaemonAnswers: a daemon of Linux containers does, and one of Windows containers or none does not', () => {
    function daemon(status: number, stdout: string): CommandRunner {
      return () => ({status, stdout, stderr: ''});
    }
    deepStrictEqual(
      [
        linuxDaemonAnswers(daemon(0, 'linux\n')),
        linuxDaemonAnswers(daemon(0, 'windows\n')),
        linuxDaemonAnswers(daemon(1, 'linux\n')),
      ],
      [true, false, false],
    );
  });
});
