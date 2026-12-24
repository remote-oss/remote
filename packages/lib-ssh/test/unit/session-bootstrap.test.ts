import {deepStrictEqual, throws} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {withNoise} from 'lib-host/testing/noise';
import {
  bootstrapEventOf,
  bootstrapLogLine,
  connectionStart,
  loginShellStart,
  tunnelStart,
  preludeProgram,
  sessionStart,
  sessionStartFor,
} from '../../src/index.ts';
import {TUNNEL_COMMAND} from '../../src/arguments/invocation.ts';
import {
  bashLoginLead,
  sessionOpeningFor,
} from '../../src/connection-server/session-bootstrap.ts';
import {powershellSessionStart} from '../../src/connection-server/powershell-session.ts';
import {planScript} from '../../src/process/remote-program.ts';

describe('the session start by platform (card #1899)', () => {
  const settings = {
    connectTimeoutSeconds: 15,
    fromHost: false,
    unboundedWaitSeconds: 60,
  };

  it('F-2701 5.0 step 5: a Windows host starts the PowerShell loop with no prelude, and every other platform the POSIX bootstrap, byte for byte', () => {
    deepStrictEqual(
      [
        sessionStartFor(settings, false, 'windows'),
        sessionStartFor(settings, false, 'linux'),
        sessionStartFor(settings, true, 'unknown'),
      ],
      [
        powershellSessionStart(),
        sessionStartFor(settings),
        sessionStartFor(settings, true),
      ],
    );
  });

  it("F-2701 5.0 step 5: with the RemoteCommand in effect a Windows session's prelude is the loop's line alone, with no exec", () => {
    const start = powershellSessionStart();
    deepStrictEqual(connectionStart(start, true, 'windows'), {
      remoteProgram: undefined,
      prelude: `${start.remoteProgram}\n`,
    });
  });
});

/** The product's data folder in the host's home that the rows give the session start. */
const DATA_FOLDER = '.remote-oss-server';

describe('the session opening by platform (card server-27, #1835)', () => {
  const WAIT = {
    connectTimeoutSeconds: 10,
    fromHost: false,
    unboundedWaitSeconds: 120,
  };

  it('#1835: a known platform keeps its start exactly, with the interpreter of its platform', () => {
    const linux = connectionStart(sessionStartFor(WAIT, false, 'linux'), false);
    const windows = powershellSessionStart();
    deepStrictEqual(
      [
        sessionOpeningFor(WAIT, false, 'linux', DATA_FOLDER),
        sessionOpeningFor(WAIT, false, 'windows', DATA_FOLDER),
      ],
      [
        {
          remoteProgram: linux.remoteProgram,
          opening: {
            kind: 'known',
            prelude: linux.prelude,
            interpreter: 'posixShell',
          },
        },
        {
          remoteProgram: windows.remoteProgram,
          opening: {kind: 'known', prelude: '', interpreter: 'powershell'},
        },
      ],
    );
  });

  /** The opening of an unknown platform whose POSIX program is `posix`. */
  function detectOf(
    posix: {remoteProgram: string; prelude: string},
    lead = '',
  ) {
    return {
      remoteProgram: undefined,
      opening: {
        kind: 'detect',
        posix: {program: posix.remoteProgram, prelude: posix.prelude, lead},
        windows: {line: `${powershellSessionStart().remoteProgram}\n`},
      },
    };
  }

  it('#1835, ruling-3368-reference-opening: an unknown platform has no remote program, and with no RemoteCommand its POSIX program is the login shell’s hand-over alone, with no second run of the startup files', () => {
    deepStrictEqual(
      sessionOpeningFor(WAIT, false, 'unknown', DATA_FOLDER),
      detectOf(loginShellStart(), bashLoginLead(DATA_FOLDER)),
    );
  });

  it('#1835, ruling-3368-reference-opening: an unknown platform with the host’s RemoteCommand in effect has no remote program, and its POSIX program is the full bootstrap, whose layer 1 runs the startup files', () => {
    deepStrictEqual(
      sessionOpeningFor(WAIT, true, 'unknown', DATA_FOLDER),
      detectOf(sessionStartFor(WAIT, false, 'unknown')),
    );
  });

  it('#1835, ruling-3368-reference-opening: the two POSIX programs differ, so the split is a choice and not a rename', () => {
    deepStrictEqual(
      loginShellStart().prelude === sessionStartFor(WAIT).prelude,
      false,
    );
  });
});

describe('the connection start (card connect-92, #1407)', () => {
  it('F-2704 AC-30: with no RemoteCommand in effect the start is returned as it is', () => {
    const start = sessionStart(15);
    deepStrictEqual(connectionStart(start, false), start);
  });

  it('F-2704 AC-30: with one in effect there is no remote program, and the prelude is the exec line followed by the original prelude, byte for byte', () => {
    const start = sessionStart(15);
    const connection = connectionStart(start, true);
    deepStrictEqual(connection, {
      remoteProgram: undefined,
      prelude: `exec ${start.remoteProgram}\n${start.prelude}`,
    });
  });

  it('F-2704 AC-30: the exec line is not part of the prelude the program counts', () => {
    const start = sessionStart(15);
    const connection = connectionStart(start, true);
    deepStrictEqual(
      [
        connection.prelude.endsWith(start.prelude),
        connection.prelude.split('\n')[0]?.startsWith('exec sh -c '),
        start.remoteProgram.includes(
          String(Buffer.byteLength(start.prelude, 'utf8')),
        ),
      ],
      [true, true, true],
    );
  });
});

describe('the tunnel start (card connect-94, #1445)', () => {
  it('F-2107 BR-1: with no RemoteCommand in effect the tunnel command is the remote program and nothing is fed', () => {
    deepStrictEqual(tunnelStart(false), {remoteProgram: TUNNEL_COMMAND});
  });

  it('F-2107 BR-1: with one in effect there is no remote program, and the input is exactly one line, ending in a newline, that execs the command in sh', () => {
    const {remoteProgram, input} = tunnelStart(true);
    deepStrictEqual(
      [
        remoteProgram,
        input?.endsWith('\n'),
        input?.split('\n').length,
        input?.startsWith('exec sh -c '),
        input?.includes('exec sleep 2147483647'),
      ],
      [undefined, true, 2, true, true],
    );
  });
});

describe('the session start (card ssh-34, #443)', () => {
  it('#443: the prelude starts with the bound and ends with exec sh', () => {
    const {prelude} = sessionStart(15);
    deepStrictEqual(
      [
        prelude.startsWith('LAYER1_SECONDS=15\n'),
        prelude.endsWith('exec sh\n'),
      ],
      [true, true],
    );
  });

  it('#443: the remote program reads the prelude by its UTF-8 byte length', () => {
    const {prelude, remoteProgram} = sessionStart(15);
    deepStrictEqual(
      remoteProgram,
      `sh -c 'eval "$(dd bs=1 count=${String(Buffer.byteLength(prelude, 'utf8'))} 2>/dev/null)"'`,
    );
  });

  it('connect-111: a session that goes on after the bound reports the timeout and leaves out the exit, and its program counts its own longer prelude', () => {
    const ending = sessionStart(15);
    const going = sessionStart(15, true);
    deepStrictEqual(
      [
        ending.prelude.includes('\n    exit 124\n'),
        going.prelude.includes('\n    exit 124\n'),
        going.prelude.includes('LAYER1-TIMEOUT'),
        going.remoteProgram.includes(
          String(Buffer.byteLength(going.prelude, 'utf8')),
        ),
      ],
      [true, false, true, true],
    );
  });

  it('#443: a bound of 0 is a RangeError', () => {
    throws(() => sessionStart(0), RangeError);
  });

  it('#443: a bound of 601 is a RangeError', () => {
    throws(() => sessionStart(601), RangeError);
  });

  it('#443: a bound of 1.5 is a RangeError', () => {
    throws(() => sessionStart(1.5), RangeError);
  });

  it('#443: the bounds 1 and 600 are accepted', () => {
    deepStrictEqual(
      [sessionStart(1).prelude, sessionStart(600).prelude].map(
        prelude => prelude.split('\n')[0],
      ),
      ['LAYER1_SECONDS=1', 'LAYER1_SECONDS=600'],
    );
  });

  it('§S10: the remote program holds exactly two single quotes and no newline', () => {
    const {remoteProgram} = sessionStart(15);
    deepStrictEqual(
      [remoteProgram.split("'").length - 1, remoteProgram.includes('\n')],
      [2, false],
    );
  });

  it('#443: planScript with an input and an environment uses the same form', () => {
    const plan = planScript({
      script: 'cat',
      interpreter: 'posixShell',
      environment: {NAME: 'x'},
      input: {kind: 'text', text: 'data'},
    });
    deepStrictEqual(
      plan.kind === 'planned' ? plan.remoteProgram : plan.reason,
      preludeProgram(Buffer.byteLength("NAME='x'\nexport NAME\ncat\n", 'utf8')),
    );
  });

  it("F-2105 BR-3: a host's ConnectTimeout 10 bounds the login shell at the wait, 12", () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 10,
        fromHost: true,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(12),
    );
  });

  it('F-2105 BR-3: the default 15 bounds it at 17', () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 15,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(17),
    );
  });

  it('F-2105 BR-3: a setting of 7 bounds it at 9', () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 7,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(9),
    );
  });

  it('F-2105 BR-3: a wait of 20 s is a bound of 22', () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 20,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(22),
    );
  });

  it("F-2105 BR-4: the setting's 0 is a bound of 2", () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 0,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(2),
    );
  });

  it("F-2105 BR-4: a host's own 0 takes the unbounded wait", () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 0,
        fromHost: true,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(600),
    );
  });

  it('F-2105 BR-3: a wait of 7.5 s rounds up to 10', () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 7.5,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(10),
    );
  });

  it('F-2105 BR-3: a wait past the ceiling is the ceiling', () => {
    deepStrictEqual(
      sessionStartFor({
        connectTimeoutSeconds: 5000,
        fromHost: false,
        unboundedWaitSeconds: 600,
      }),
      sessionStart(600),
    );
  });
});

/** A fake login shell: an executable script in a folder of its own, and a folder for the bootstrap's temporary files. */
function shellOf(body: string): {
  shell: string;
  temporary: string;
  remove(): void;
} {
  const folder = mkdtempSync(path.join(tmpdir(), 'bootstrap-'));
  const shell = path.join(folder, 'login-shell');
  const temporary = path.join(folder, 'tmp');
  mkdirSync(temporary);
  writeFileSync(shell, `#!/bin/sh\n${body}\n`, {mode: 0o755});
  return {
    shell,
    temporary,
    remove: () => {
      rmSync(folder, {recursive: true, force: true});
    },
  };
}

/** What the bootstrap printed and how it ended when `sh` ran it with the fake login shell and `input` after it. */
function bootstrapWith(
  body: string,
  seconds: number,
  input = '',
): {output: string; status: number | null; leftover: string[]} {
  const fake = shellOf(body);
  try {
    const result = spawnSync('sh', ['-c', sessionStart(seconds).prelude], {
      encoding: 'utf8',
      input,
      env: {
        PATH: process.env.PATH ?? '',
        SHELL: fake.shell,
        TMPDIR: fake.temporary,
      },
      timeout: 20_000,
    });
    return {
      output: result.stdout,
      status: result.status,
      leftover: readdirSync(fake.temporary),
    };
  } finally {
    fake.remove();
  }
}

describe('the session bootstrap run by sh (card ssh-38, #443)', () => {
  it('F-2704 AC-11: a login shell that outlasts the bound ends the session with one line and the status 124', () => {
    const {output, status} = bootstrapWith('sleep 30', 1);
    deepStrictEqual([output, status], ['\nLAYER1-TIMEOUT 1\n', 124]);
  });

  it('F-2704 AC-13: a login shell that ends at once without the start line ends the session with one line and the status 1', () => {
    const {output, status} = bootstrapWith('exit 1', 5);
    deepStrictEqual([output, status], ['\nLAYER1-EXITED 1\n', 1]);
  });

  it("F-2704 AC-13: the line names the login shell's own status", () => {
    deepStrictEqual(bootstrapWith('exit 7', 5).output, '\nLAYER1-EXITED 7\n');
  });

  it('#443: a login shell that prints the start line goes on to the commands, with no marker', () => {
    const {output, status} = bootstrapWith('exec sh', 5, 'echo ok\n');
    deepStrictEqual([output, status], ['\nLAYER1-READY\nok\n', 0]);
  });

  it('ADR-0010: a startup file that prints LAYER1-START is not evaluated', () => {
    const {output, status} = bootstrapWith(
      'echo LAYER1-START; echo "exit 3"; exec sh',
      5,
      'echo ok\n',
    );
    deepStrictEqual([output, status], ['\nLAYER1-READY\nok\n', 0]);
  });

  it('ADR-0010: startup output around the environment changes nothing, and the environment arrives', () => {
    const {output, status} = bootstrapWith(
      [
        'echo "ERROR: Your fridge is not running"',
        'echo "ERROR: fridge" >&2',
        'echo "exit 3"',
        'echo "\'; kill -9 $$; echo \'"',
        'export FOO=bar',
        'exec sh',
      ].join('\n'),
      5,
      'echo "$FOO"\n',
    );
    deepStrictEqual([output, status], ['\nLAYER1-READY\nbar\n', 0]);
  });

  it('F-2704 AC-11: a startup that reads its input takes the command line, so the shell ends without writing the environment', () => {
    const {output, status} = bootstrapWith('read LINE', 5);
    deepStrictEqual([output, status], ['\nLAYER1-EXITED 0\n', 1]);
  });

  it('#443: with no usable login shell the session still reaches the commands, after the ready line', () => {
    const fake = shellOf('exit 1');
    try {
      const result = spawnSync('sh', ['-c', sessionStart(5).prelude], {
        encoding: 'utf8',
        input: 'echo ok\n',
        env: {PATH: process.env.PATH ?? ''},
        timeout: 20_000,
      });
      deepStrictEqual(
        [result.stdout, result.status],
        ['\nLAYER1-READY\nok\n', 0],
      );
    } finally {
      fake.remove();
    }
  });

  it('#443: the temporary folder is gone after the timeout', () => {
    deepStrictEqual(bootstrapWith('sleep 30', 1).leftover, []);
  });

  it('#443: the temporary folder is gone after a login shell that exited', () => {
    deepStrictEqual(bootstrapWith('exit 1', 5).leftover, []);
  });

  it('#443: the temporary folder is gone after the start line', () => {
    deepStrictEqual(bootstrapWith('exec sh', 5, 'true\n').leftover, []);
  });
});

/**
 * The prelude runs on the remote host's own `/bin/sh`, which this row stands in for with the client's: a Windows client
 * has none, and runs no prelude (the platform scope of tools/platform-scope.ts, #4120; card #5985).
 */
describeHostScriptRuns(
  'the session bootstrap run by /bin/sh with no temporary folder (card ssh-38, #443)',
  () => {
    it('#443: with no temporary folder the session still reaches the commands, after the ready line', () => {
      const fake = shellOf('exit 1');
      try {
        const folder = path.join(path.dirname(fake.shell), 'bin');
        mkdirSync(folder);
        writeFileSync(path.join(folder, 'mktemp'), '#!/bin/sh\nexit 1\n', {
          mode: 0o755,
        });
        symlinkSync('/bin/sh', path.join(folder, 'sh'));
        const result = spawnSync('/bin/sh', ['-c', sessionStart(5).prelude], {
          encoding: 'utf8',
          input: 'echo ok\n',
          env: {PATH: folder, SHELL: fake.shell},
          timeout: 20_000,
        });
        deepStrictEqual(
          [result.stdout, result.status],
          ['\nLAYER1-READY\nok\n', 0],
        );
      } finally {
        fake.remove();
      }
    });
  },
);

describe('the reader of the bootstrap lines (card ssh-38, #443)', () => {
  it('F-2704 AC-11: LAYER1-TIMEOUT 5 is a timeout of 5 seconds', () => {
    deepStrictEqual(bootstrapEventOf('LAYER1-TIMEOUT 5'), {
      kind: 'timeout',
      seconds: 5,
    });
  });

  it('F-2704 AC-13: LAYER1-EXITED 7 is an exit with status 7', () => {
    deepStrictEqual(bootstrapEventOf('LAYER1-EXITED 7'), {
      kind: 'exited',
      status: 7,
    });
  });

  it('#443: LAYER1-READY is ready', () => {
    deepStrictEqual(bootstrapEventOf('LAYER1-READY'), {kind: 'ready'});
  });

  it('#443: a terminal line end is left out of the line', () => {
    deepStrictEqual(bootstrapEventOf('LAYER1-READY\r'), {kind: 'ready'});
  });

  it("#443: a line that only contains a marker, or has text after it, is a run's output", () => {
    deepStrictEqual(
      [
        bootstrapEventOf('echo LAYER1-READY'),
        bootstrapEventOf('LAYER1-READY now'),
        bootstrapEventOf('LAYER1-TIMEOUT x'),
        bootstrapEventOf(''),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });

  it('ADR-0010: the bootstrap lines: noise around and inside its stream changes nothing', () => {
    deepStrictEqual(
      [
        ...withNoise(['xLAYER1-READY', 'LAYER1-READY now']).map(line =>
          bootstrapEventOf(line),
        ),
        bootstrapEventOf('LAYER1-READY\r'),
      ],
      [...withNoise(['', '']).map(() => undefined), {kind: 'ready'}],
    );
  });

  it('F-2704 AC-11: the log line of a timeout names the seconds', () => {
    deepStrictEqual(
      bootstrapLogLine({kind: 'timeout', seconds: 5}),
      'the login shell did not finish its startup within 5 s',
    );
  });

  it('F-2704 AC-25: the log line of an exit names the status', () => {
    deepStrictEqual(
      bootstrapLogLine({kind: 'exited', status: 1}),
      "the SSH session ended before the host reported its platform: the login shell's startup exited with status 1",
    );
  });
});

describe('the start of a session whose shell is the login shell already (#3368, ruling-3368-layer1)', () => {
  it('F-2704 AC-14: it is the ready line and the hand-over alone: no second login shell, no watchdog, no bound', () => {
    deepStrictEqual(
      loginShellStart().prelude,
      "printf '\\nLAYER1-READY\\n'\nexec sh\n",
    );
  });

  it('F-2704 AC-14: the program that reads it counts its bytes', () => {
    const start = loginShellStart();
    deepStrictEqual(
      start.remoteProgram,
      preludeProgram(Buffer.byteLength(start.prelude, 'utf8')),
    );
  });

  it('F-2704 AC-14: run by sh it reaches the commands after the ready line and never starts $SHELL', () => {
    const fake = shellOf('echo started >"$(dirname "$0")/ran"');
    try {
      const result = spawnSync('sh', ['-c', loginShellStart().prelude], {
        encoding: 'utf8',
        input: 'echo ok\n',
        env: {PATH: process.env.PATH ?? '', SHELL: fake.shell},
        timeout: 20_000,
      });
      deepStrictEqual(
        [
          result.stdout,
          result.status,
          existsSync(path.join(path.dirname(fake.shell), 'ran')),
        ],
        ['\nLAYER1-READY\nok\n', 0, false],
      );
    } finally {
      fake.remove();
    }
  });

  it('F-2704 AC-14: what the login shell exported reaches the commands, as the shell it started would have given it', () => {
    const result = spawnSync('sh', ['-c', loginShellStart().prelude], {
      encoding: 'utf8',
      input: 'echo "$FROM_PROFILE"\n',
      env: {PATH: process.env.PATH ?? '', FROM_PROFILE: 'exported'},
      timeout: 20_000,
    });
    deepStrictEqual(result.stdout, '\nLAYER1-READY\nexported\n');
  });
});

describeHostScriptRuns(
  'the start of a session whose login bash reads no startup files (card #3574, F-2704 AC-34)',
  () => {
    /** A home folder holding the files of `files`, with the file `count` that the profiles append a line to. */
    function homeWith(files: Readonly<Record<string, string>>): {
      home: string;
      runs: () => number;
      memo: string;
      remove: () => void;
    } {
      const home = mkdtempSync(path.join(tmpdir(), 'bash-login-'));
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(
          path.join(home, name),
          text.replaceAll('COUNT', path.join(home, 'count')),
        );
      }
      return {
        home,
        runs: () =>
          existsSync(path.join(home, 'count'))
            ? readFileSync(path.join(home, 'count'), 'utf8')
                .split('\n')
                .filter(Boolean).length
            : 0,
        memo: path.join(home, DATA_FOLDER, 'bash-login-reads'),
        remove: () => {
          rmSync(home, {recursive: true, force: true});
        },
      };
    }

    /** The key under which this host's bash is remembered. */
    function bashKey(): string {
      return spawnSync(
        'bash',
        ['-c', 'printf "%s %s" "$BASH" "$BASH_VERSION"'],
        {encoding: 'utf8'},
      ).stdout;
    }

    /** What the prelude printed when the session's shell was bash, a login shell that reads no files with `bare`, after `input`. */
    function sessionOf(
      home: string,
      input: string,
      bare: boolean,
    ): {stdout: string; status: number | null} {
      const result = spawnSync(
        'bash',
        [...(bare ? ['--noprofile', '-l'] : ['-c', 'exec -a -bash bash'])],
        {
          encoding: 'utf8',
          input: `${bashLoginLead(DATA_FOLDER)}${input}`,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: home,
            SHELL: spawnSync('sh', ['-c', 'command -v bash'], {
              encoding: 'utf8',
            }).stdout.trim(),
          },
          timeout: 30_000,
        },
      );
      return {stdout: result.stdout, status: result.status};
    }

    const PROFILE = 'echo ran >>COUNT\nexport FROM_PROFILE=exported\n';

    it('F-2704 AC-34: whichever way this host’s bash is built, a login bash session runs .bash_profile once and its export reaches the commands', () => {
      const host = homeWith({'.bash_profile': PROFILE});
      try {
        const session = sessionOf(host.home, 'echo "$FROM_PROFILE"\n', false);
        deepStrictEqual([session.stdout, host.runs()], ['exported\n', 1]);
      } finally {
        host.remove();
      }
    });

    it('F-2704 AC-34: a bash that read nothing (remembered as such) has /etc/profile and then the first readable of .bash_profile, .bash_login and .profile run once, and no later one', () => {
      const host = homeWith({
        '.bash_login': PROFILE,
        '.profile': 'echo profile >>COUNT\n',
      });
      mkdirSync(path.dirname(host.memo));
      writeFileSync(host.memo, `${bashKey()}=none\n`);
      try {
        const session = sessionOf(host.home, 'echo "$FROM_PROFILE"\n', true);
        deepStrictEqual(
          [session.stdout, readFileSync(path.join(host.home, 'count'), 'utf8')],
          ['exported\n', 'ran\n'],
        );
      } finally {
        host.remove();
      }
    });

    it('F-2704 AC-34: a bash remembered as one that reads its files runs none of them again', () => {
      const host = homeWith({'.bash_profile': PROFILE});
      mkdirSync(path.dirname(host.memo));
      writeFileSync(host.memo, `${bashKey()}=reads\n`);
      try {
        const session = sessionOf(host.home, 'echo "$FROM_PROFILE"\n', true);
        deepStrictEqual([session.stdout, host.runs()], ['\n', 0]);
      } finally {
        host.remove();
      }
    });

    it('F-2704 AC-34: with nothing remembered the host’s answer is written under the data folder, one line for this bash', () => {
      const host = homeWith({'.bash_profile': PROFILE});
      try {
        sessionOf(host.home, 'true\n', true);
        deepStrictEqual(
          readFileSync(host.memo, 'utf8').replace(
            /=(reads|none)\n$/,
            '=ANSWER\n',
          ),
          `${bashKey()}=ANSWER\n`,
        );
      } finally {
        host.remove();
      }
    });

    it('F-2704 AC-34: the folder of the answer follows the data folder name it is given', () => {
      deepStrictEqual(
        [
          bashLoginLead('.first-server').includes(
            `"$HOME"/'.first-server'/bash-login-reads`,
          ),
          bashLoginLead('.second-server').includes(
            `"$HOME"/'.second-server'/bash-login-reads`,
          ),
          bashLoginLead('.second-server').includes('.first-server'),
        ],
        [true, true, false],
      );
    });

    it('F-2704 AC-11: a startup file that reads a line takes the line after the lead, as Debian’s own read takes it, so the commands never run', () => {
      const host = homeWith({
        '.bash_profile': 'read line\necho "got:$line" >>COUNT\n',
      });
      mkdirSync(path.dirname(host.memo));
      writeFileSync(host.memo, `${bashKey()}=none\n`);
      try {
        const session = sessionOf(host.home, 'echo after\n', true);
        deepStrictEqual(
          [session.stdout, readFileSync(path.join(host.home, 'count'), 'utf8')],
          ['', 'got:echo after\n'],
        );
      } finally {
        host.remove();
      }
    });

    it('card #3574, F-2704 AC-26: a startup file that ends the shell ends the session at once, and one that replaces the shell goes on reading the session’s input, as Debian’s own read does', () => {
      const exits = homeWith({'.bash_profile': 'exit 3\n'});
      const replaces = homeWith({'.bash_profile': 'exec sh\n'});
      for (const host of [exits, replaces]) {
        mkdirSync(path.dirname(host.memo));
        writeFileSync(host.memo, `${bashKey()}=none\n`);
      }
      try {
        deepStrictEqual(
          [
            sessionOf(exits.home, 'echo after\n', true),
            sessionOf(replaces.home, 'echo after\n', true),
          ],
          [
            {stdout: '', status: 3},
            {stdout: 'after\n', status: 0},
          ],
        );
      } finally {
        exits.remove();
        replaces.remove();
      }
    });
  },
);
