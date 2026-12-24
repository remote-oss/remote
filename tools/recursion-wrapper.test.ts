import {deepStrictEqual, strictEqual} from 'node:assert';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {whereModesAreKept} from './platform-scope.ts';
import {
  FULL_TABLE,
  FULL_TABLE_STATUS,
  recursionWrapper,
  type RecursionWrapper,
  WRAPPER_SOURCE,
} from '../tests/acceptance/windows/recursion-wrapper.ts';

describe('the ssh wrapper of the ProxyJump recursion rows, on every client (F-2310 AC-32)', () => {
  let folder = '';
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'recursion-wrapper-'));
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true, maxRetries: 5});
  });

  /** A wrapper in `folder` whose starts are kept in `folder/starts`, of the real program `real`. */
  function wrapperOf(
    real: string,
    past: RecursionWrapper['past'],
    limit = 2,
  ): RecursionWrapper {
    const starts = path.join(folder, 'starts');
    mkdirSync(starts, {recursive: true});
    return {
      folder: path.join(folder, 'bin'),
      starts,
      real,
      limit,
      past,
      marker: 'held-c2664',
    };
  }

  /** A Linux client, whose wrapper is never compiled. */
  const LINUX = {
    platform: 'linux',
    compile: (): string => {
      throw new Error('no compiler on linux');
    },
  };

  it('on Linux and macOS the wrapper is a bash script that puts its folder first on the search path and fails past the limit as a full process table would', () => {
    const wrapper = wrapperOf('/usr/bin/ssh', 'fail');
    const script = recursionWrapper(wrapper, LINUX);
    deepStrictEqual(
      {
        script,
        text: readFileSync(script, 'utf8').split('\n'),
        executable: whereModesAreKept((statSync(script).mode & 0o111) !== 0),
      },
      {
        script: path.join(wrapper.folder, 'ssh'),
        text: [
          '#!/bin/bash',
          `PATH="${wrapper.folder}:$PATH"; export PATH`,
          `started=$(ls "${wrapper.starts}" | wc -l)`,
          `if [ "$started" -ge 2 ]; then echo "${FULL_TABLE}" >&2; exit ${String(FULL_TABLE_STATUS)}; fi`,
          `: > "${wrapper.starts}/$$"`,
          'exec -a ssh "/usr/bin/ssh" "$@"',
          '',
        ],
        executable: whereModesAreKept(true),
      },
    );
  });

  it('on Linux and macOS a wrapper that holds past the limit becomes a sleep named after its marker that ignores HUP and TERM', () => {
    const script = recursionWrapper(wrapperOf('/usr/bin/ssh', 'hold'), LINUX);
    strictEqual(
      readFileSync(script, 'utf8').split('\n')[3],
      'if [ "$started" -ge 2 ]; then trap "" HUP TERM; exec -a "ssh-held-c2664" sleep 600; fi',
    );
  });

  it('on Windows the wrapper is `ssh.exe`, compiled in its folder, beside `ssh.wrapper` naming the real ssh, the starts folder, the limit and what it does past it', () => {
    const wrapper = wrapperOf(
      'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
      'hold',
    );
    const compiled: string[] = [];
    const program = recursionWrapper(wrapper, {
      platform: 'win32',
      compile: into => {
        compiled.push(into);
        mkdirSync(into, {recursive: true});
        const output = path.join(into, 'ssh.exe');
        writeFileSync(output, 'compiled');
        return output;
      },
    });
    deepStrictEqual(
      {
        program,
        compiled,
        settings: readFileSync(
          path.join(wrapper.folder, 'ssh.wrapper'),
          'utf8',
        ),
      },
      {
        program: path.join(wrapper.folder, 'ssh.exe'),
        compiled: [wrapper.folder],
        settings: `C:\\Windows\\System32\\OpenSSH\\ssh.exe\r\n${wrapper.starts}\r\n2\r\nhold\r\n`,
      },
    );
  });

  it('the Windows wrapper starts the real ssh with its own path as argv[0], so a hop comes back through it, and inherits the standard handles', () => {
    deepStrictEqual(
      [
        'StringBuilder line = new StringBuilder(Quote(program));',
        'CreateProcess(real, line, IntPtr.Zero, IntPtr.Zero, true, 0,',
        'GetExitCodeProcess(started.Process, out status);',
        'Redirect',
      ].map(part => WRAPPER_SOURCE.includes(part)),
      [true, true, true, false],
    );
  });

  // Only a Windows client has the compiler these rows need.
  if (process.platform === 'win32') {
    /** A wrapper whose real program is Node.js, which `arguments` tell what to do. */
    function nodeWrapper(
      past: RecursionWrapper['past'],
      limit = 2,
    ): {program: string; wrapper: RecursionWrapper} {
      const wrapper = wrapperOf(process.execPath, past, limit);
      return {program: recursionWrapper(wrapper), wrapper};
    }

    it('the compiled wrapper gives the real program its own path as argv[0], the arguments, stdin, stdout, stderr and the exit status, and keeps one start', () => {
      const {program, wrapper} = nodeWrapper('fail');
      const result = spawnSync(
        program,
        [
          '-e',
          "let given = ''; process.stdin.on('data', part => { given += part; }).on('end', () => { process.stdout.write(`${process.argv0}|${process.argv[1]}|${given}`); process.stderr.write('error'); process.exit(7); });",
          'a b',
        ],
        {encoding: 'utf8', input: 'typed'},
      );
      const [argumentZero, ...given] = result.stdout.split('|');
      deepStrictEqual(
        {
          status: result.status,
          // Windows may name the temporary folder in its short form here and in its long form in the wrapper.
          argumentZero: [
            program,
            path.join(realpathSync.native(wrapper.folder), 'ssh.exe'),
          ].includes(argumentZero ?? ''),
          given,
          stderr: result.stderr,
          starts: readdirSync(wrapper.starts).length,
        },
        {
          status: 7,
          argumentZero: true,
          given: ['a b', 'typed'],
          stderr: 'error',
          starts: 1,
        },
      );
    });

    it('past the limit the compiled wrapper that fails starts nothing and ends as a full process table makes ssh end', () => {
      const {program, wrapper} = nodeWrapper('fail', 0);
      const result = spawnSync(program, ['-e', "process.stdout.write('ran')"], {
        encoding: 'utf8',
      });
      deepStrictEqual(
        {
          status: result.status,
          stdout: result.stdout,
          stderr: result.stderr.trim(),
          starts: readdirSync(wrapper.starts).length,
        },
        {status: FULL_TABLE_STATUS, stdout: '', stderr: FULL_TABLE, starts: 0},
      );
    });

    it('past the limit the compiled wrapper that holds starts nothing and is still running after 2 s', async () => {
      const {program, wrapper} = nodeWrapper('hold', 0);
      const held = spawn(program, ['-e', "process.stdout.write('ran')"]);
      const ended = once(held, 'exit');
      try {
        await new Promise(resolve => setTimeout(resolve, 2000));
        deepStrictEqual(
          {
            running: held.exitCode === null,
            starts: readdirSync(wrapper.starts).length,
          },
          {running: true, starts: 0},
        );
      } finally {
        held.kill();
        await ended;
      }
    });

    it('with no real program the compiled wrapper writes one line naming it and ends with 127', () => {
      const missing = path.join(folder, 'no-ssh', 'ssh.exe');
      const program = recursionWrapper(wrapperOf(missing, 'fail'));
      const result = spawnSync(program, [], {encoding: 'utf8'});
      deepStrictEqual(
        {
          status: result.status,
          lines: result.stderr.trim().split('\n').length,
          names: result.stderr.includes(missing),
        },
        {status: 127, lines: 1, names: true},
      );
    });

    it('the C# of the wrapper compiles', () => {
      strictEqual(
        existsSync(recursionWrapper(wrapperOf(process.execPath, 'fail'))),
        true,
      );
    });
  }
});
