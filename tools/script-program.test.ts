import {deepStrictEqual, strictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  firstShell,
  LAUNCHER_SOURCE,
  scriptProgram,
  type ScriptProgramHost,
  shellCandidates,
  shellPath,
} from '../tests/acceptance/windows/script-program.ts';
import {compiledCsharp} from '../tests/acceptance/windows/csharp-program.ts';

describe('the program a row writes from a shell script, on every client (card #4507)', () => {
  let folder = '';
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'script-program-'));
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** A Windows machine whose launcher is a file of `folder` that holds `marker`. */
  function windows(marker: string): ScriptProgramHost {
    return {
      platform: 'win32',
      launcher: () => {
        const launcher = path.join(folder, 'launcher.exe');
        writeFileSync(launcher, marker);
        return launcher;
      },
      shell: () => 'C:\\Program Files\\Git\\bin\\sh.exe',
    };
  }

  it('#4507: on Linux and macOS the program is the script itself, executable, and the path is its own', () => {
    const program = scriptProgram(folder, 'wrapper', 'echo hi', {
      platform: 'linux',
      launcher: () => {
        throw new Error('no launcher on linux');
      },
      shell: () => {
        throw new Error('no shell on linux');
      },
    });
    deepStrictEqual(
      {
        program,
        text: readFileSync(program, 'utf8'),
        executable: (statSync(program).mode & 0o111) !== 0,
        files: existsSync(`${program}.exe`),
      },
      {
        program: path.join(folder, 'wrapper'),
        text: '#!/bin/sh\necho hi\n',
        executable: true,
        files: false,
      },
    );
  });

  it('#4507: on Windows the program is `<name>.exe`, a copy of the launcher, beside `<name>.sh` with the same text and `<name>.shell` naming the shell', () => {
    const program = scriptProgram(
      path.join(folder, 'made', 'deeper'),
      'wrapper',
      'echo hi',
      windows('LAUNCHER'),
    );
    const stem = path.join(folder, 'made', 'deeper', 'wrapper');
    deepStrictEqual(
      {
        program,
        launcher: readFileSync(`${stem}.exe`, 'utf8'),
        script: readFileSync(`${stem}.sh`, 'utf8'),
        shell: readFileSync(`${stem}.shell`, 'utf8'),
        bare: existsSync(stem),
      },
      {
        program: `${stem}.exe`,
        launcher: 'LAUNCHER',
        script: '#!/bin/sh\necho hi\n',
        shell: 'C:\\Program Files\\Git\\bin\\sh.exe',
        bare: false,
      },
    );
  });

  it('#4507: a path in script text has forward slashes on Windows only', () => {
    deepStrictEqual(
      [
        shellPath('C:\\Users\\run\\calls.txt', 'win32'),
        shellPath('/tmp/run/calls.txt', 'linux'),
        shellPath('C:\\keeps\\on\\mac', 'darwin'),
      ],
      ['C:/Users/run/calls.txt', '/tmp/run/calls.txt', 'C:\\keeps\\on\\mac'],
    );
  });

  it('#4507: the shell is Git for Windows’ in the program folders first, then the search path, and none fails naming every place it looked', () => {
    const candidates = shellCandidates(
      ['C:\\Program Files', 'C:\\Program Files (x86)'],
      'C:\\tools;;D:\\more',
    );
    const second = candidates[1] ?? '';
    let failure = '';
    try {
      firstShell(candidates, () => false);
    } catch (error) {
      failure = (error as Error).message;
    }
    deepStrictEqual(
      {
        candidates,
        found: firstShell(candidates, file => file === second),
        failure,
      },
      {
        candidates: [
          'C:\\Program Files\\Git\\bin\\sh.exe',
          'C:\\Program Files\\Git\\usr\\bin\\sh.exe',
          'C:\\Program Files (x86)\\Git\\bin\\sh.exe',
          'C:\\Program Files (x86)\\Git\\usr\\bin\\sh.exe',
          'C:\\tools\\sh.exe',
          'D:\\more\\sh.exe',
        ],
        found: 'C:\\Program Files\\Git\\usr\\bin\\sh.exe',
        failure: `no sh.exe for the stand-in programs: ${candidates.join(', ')}`,
      },
    );
  });

  it('#4507: the launcher’s source starts the shell on its own `.sh` with the call’s arguments quoted, redirects nothing and gives back the shell’s exit code', () => {
    deepStrictEqual(
      [
        'stem + ".shell"',
        'stem + ".sh"',
        'Quote(argument)',
        'child.ExitCode',
        'Redirect',
      ].map(part => LAUNCHER_SOURCE.includes(part)),
      [true, true, true, true, false],
    );
  });

  // Only a Windows client has the compiler and Git's shell these two rows need.
  if (process.platform === 'win32') {
    it('#4507: the compiled launcher passes the arguments, the exit status, stdout and stderr through byte for byte', () => {
      const program = scriptProgram(
        path.join(folder, 'run'),
        'echoing',
        'printf "%s|" "$@"; printf "\\\\n"; printf "error\\\\n" >&2; exit 7',
      );
      mkdirSync(path.join(folder, 'unused'));
      const result = spawnSync(program, ['a b', '"quoted"', 'trailing\\'], {
        encoding: 'buffer',
      });
      deepStrictEqual(
        {
          status: result.status,
          stdout: result.stdout.toString('latin1'),
          stderr: result.stderr.toString('latin1'),
        },
        {status: 7, stdout: 'a b|"quoted"|trailing\\|\n', stderr: 'error\n'},
      );
    });

    it('#4507: the C# of the launcher compiles', () => {
      strictEqual(
        existsSync(
          compiledCsharp(folder, 'launcher', 'launcher.exe', LAUNCHER_SOURCE),
        ),
        true,
      );
    });
  }
});
