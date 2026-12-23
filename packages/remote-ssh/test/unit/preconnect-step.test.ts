import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger, type Level} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {
  ClientPlatform,
  FailureHint,
  ProcessHandle,
  ProcessSpecification,
} from 'lib-ssh';
import {connect} from '../../src/pipeline/connect.ts';
import {
  PATH_VARIABLE,
  POWERSHELL_WRAPPER,
  preconnectStep,
  REFUSAL_MARKER,
} from '../../src/pipeline/preconnect-step.ts';
import type {ConnectInput} from '../../src/pipeline/steps.ts';
import {contentHashOf} from '../../src/preconnect/approvals.ts';
import {programPath} from '../../src/preconnect/script-path.ts';
import type {PreconnectAnswer} from '../../src/surfaces/preconnect-dialog.ts';
import {INPUT, setup, steps} from './pipeline.fixture.ts';

/** The alias of the fixture's input, `dev`. */
const ALIAS = 'dev';

const HOME = '/home/alex';
const WORK = '/work';
const SCRIPT = path.resolve('/scripts/renew.sh');
const WINDOWS_SCRIPT = 'C:\\scripts\\pre.ps1';
const WINDOWS_SHELL_SCRIPT = 'C:\\scripts\\pre.sh';
const WINDOWS_BARE_EXTENSION = 'C:\\scripts\\.ps1';
const UNSUPPORTED =
  'Unsupported script type. Provide a .ps1 script on Windows.';
const BYTES = new TextEncoder().encode('#!/bin/sh\n');
const OTHER_BYTES = new TextEncoder().encode('#!/bin/sh\necho changed\n');

/** What the script's process does when it is started. */
type Behaviour = (process: FakeProcess) => void;

/** A started process the test drives. */
class FakeProcess implements ProcessHandle {
  inputEnded = false;
  killed = false;
  private readonly outputs: Array<(chunk: string) => void> = [];
  private readonly errors: Array<(chunk: string) => void> = [];
  private readonly exits: Array<(status: number | undefined) => void> = [];

  onOutput(listener: (chunk: string) => void): void {
    this.outputs.push(listener);
  }
  onError(listener: (chunk: string) => void): void {
    this.errors.push(listener);
  }
  onExit(listener: (status: number | undefined) => void): void {
    this.exits.push(listener);
  }
  write(): Promise<void> {
    return Promise.resolve();
  }
  endInput(): void {
    this.inputEnded = true;
  }
  kill(): void {
    this.killed = true;
  }
  printLine(chunk: string): void {
    this.outputs.forEach(listener => {
      listener(chunk);
    });
  }
  complain(chunk: string): void {
    this.errors.forEach(listener => {
      listener(chunk);
    });
  }
  end(status: number | undefined): void {
    this.exits.forEach(listener => {
      listener(status);
    });
  }
}

/** The world a run of the step sees, and what it did in it. */
class Scene {
  files = new Map<string, Uint8Array | Error>([[SCRIPT, BYTES]]);
  present = new Set<string>([SCRIPT]);
  answers: Array<PreconnectAnswer | 'aborted'> = ['allow'];
  asked: Array<{path: string; changed: boolean}> = [];
  stored = new Map<string, string>();
  spawned: ProcessSpecification[] = [];
  spawnError: Error | undefined;
  abortOnSpawn = false;
  behaviour: Behaviour = process => {
    process.end(0);
  };
  processes: FakeProcess[] = [];
  phases: string[] = [];
  hints: FailureHint[] = [];
  prompts = 0;
  platform: ClientPlatform = 'linux';
  environment: Record<string, string> = {PATH: '/usr/bin'};
  readonly sink = new MemorySink();
  readonly abort = new AbortController();

  /** The logged lines as `level: message`. */
  logged(): string[] {
    return this.sink.lines.map(line => `${line.level}: ${line.message}`);
  }

  /** Runs the step once. */
  execute(
    setting: unknown,
    input: ConnectInput = INPUT,
  ): ReturnType<ReturnType<typeof preconnectStep>> {
    const step = preconnectStep({
      setting: () => setting,
      onRunning: () => {
        this.phases.push('running');
      },
      prompting:
        question =>
        (...argumentList) => {
          this.prompts += 1;
          return question(...argumentList);
        },
      ports: {
        readFile: file => {
          const content = this.files.get(file);
          if (content instanceof Error) {
            return Promise.reject(content);
          }
          return content === undefined
            ? Promise.reject(
                new Error(`ENOENT: no such file or directory, open '${file}'`),
              )
            : Promise.resolve(content);
        },
        exists: file => Promise.resolve(this.present.has(file)),
        spawner: specification => {
          this.spawned.push(specification);
          if (this.abortOnSpawn) {
            this.abort.abort();
          }
          if (this.spawnError !== undefined) {
            return Promise.reject(this.spawnError);
          }
          const process = new FakeProcess();
          this.processes.push(process);
          setTimeout(() => {
            this.behaviour(process);
          }, 0);
          return Promise.resolve(process);
        },
        environment: this.environment,
        workingDirectory: WORK,
        home: HOME,
        platform: this.platform,
        approvals: {
          hashFor: file => this.stored.get(file),
          remember: (file, hash) => {
            this.stored.set(file, hash);
            return Promise.resolve();
          },
        },
        dialog: {
          askUser: (file, changed) => {
            this.asked.push({path: file, changed});
            return Promise.resolve(this.answers.shift() ?? 'skip');
          },
        },
        logger: createLogger(this.sink, {minimumLevel: (): Level => 'info'}),
        recordHint: hint => {
          this.hints.push(hint);
        },
      },
    });
    return step(input, this.abort.signal);
  }
}

const DONE = {kind: 'done', value: undefined};

/** The failure the step gives for the text shown after the host's name. */
function failedWith(text: string) {
  return {kind: 'failed', failure: {kind: 'preconnectFailed', reason: {text}}};
}

/** The error lines a failure with this detail logs. */
function failureLines(detail: string): string[] {
  return [`error: the pre-connection script failed: ${detail}`];
}

describe('the pre-connection script step (card connect-87)', () => {
  it('F-2108 AC-2: with no script nothing is told, asked or logged', async () => {
    const scene = new Scene();
    const results = [
      await scene.execute(undefined),
      await scene.execute(''),
      await scene.execute({other: SCRIPT}),
      await scene.execute({[ALIAS]: null}),
    ];
    deepStrictEqual(
      [results, scene.phases, scene.prompts, scene.logged(), scene.spawned],
      [[DONE, DONE, DONE, DONE], [], 0, [], []],
    );
  });

  it('F-2108 AC-3, AC-6: a script is told as the running stage first, and Allow runs it without arguments, with the editor environment and the input closed', async () => {
    const scene = new Scene();
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [
        result,
        scene.phases,
        scene.prompts,
        scene.spawned,
        scene.processes.map(process => process.inputEnded),
        scene.logged(),
      ],
      [
        DONE,
        ['running'],
        1,
        [
          {
            program: SCRIPT,
            programArguments: [],
            environment: {PATH: '/usr/bin'},
            cwd: WORK,
          },
        ],
        [true],
        [`info: running the pre-connection script ${SCRIPT}`],
      ],
    );
  });

  it('F-2108 AC-7: each chunk of output is one line, with a trailing line feed cut, and standard error is marked', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.printLine('one\n');
      process.printLine('two\n\n');
      process.complain('trouble');
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.logged().slice(1), [
      'info: [preconnect] one',
      'info: [preconnect] two\n',
      'info: [preconnect (stderr)] trouble',
    ]);
  });

  it('F-2108 AC-6 (c5464-crlf): a chunk of either stream that ends in a carriage return and a line feed loses both, one line end only, and a lone carriage return or one inside the text stays', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.printLine('one\r\n');
      process.printLine('two\r\n\r\n');
      process.printLine('in\rside\n');
      process.complain('trouble\r\n');
      process.complain('more\r\n\n');
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.logged().slice(1), [
      'info: [preconnect] one',
      'info: [preconnect] two\r\n',
      'info: [preconnect] in\rside',
      'info: [preconnect (stderr)] trouble',
      'info: [preconnect (stderr)] more\r\n',
    ]);
  });

  it('F-2108 AC-6 (c5464-split): a carriage return that ends one chunk and a line feed that starts the next are one line end, in either stream, and the rest of the second chunk is its own line', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.printLine('one\r');
      process.printLine('\n');
      process.printLine('two\r');
      process.printLine('\nthree\n');
      process.complain('trouble\r');
      process.complain('\n');
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.logged().slice(1), [
      'info: [preconnect] one',
      'info: [preconnect] two',
      'info: [preconnect] three',
      'info: [preconnect (stderr)] trouble',
    ]);
  });

  it('F-2108 AC-6 (c5464-lone): a chunk that ends in a carriage return that no line feed follows keeps it, whether another chunk or the end of the run comes next', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.printLine('first\r');
      process.printLine('second');
      process.complain('last\r');
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.logged().slice(1), [
      'info: [preconnect] first\r',
      'info: [preconnect] second',
      'info: [preconnect (stderr)] last\r',
    ]);
  });

  it('F-2108 AC-4, AC-13: the dialog is asked with the path and the plain message when nothing is stored', async () => {
    const scene = new Scene();
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.asked, [{path: SCRIPT, changed: false}]);
  });

  it('F-2108 AC-10: Skip leaves the script out, stores nothing and goes on', async () => {
    const scene = new Scene();
    scene.answers = ['skip'];
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.spawned, [...scene.stored], scene.logged()],
      [DONE, [], [], ['info: the user skipped the pre-connection script']],
    );
  });

  it("F-2108 AC-23: Don't Ask Again stores the hash of the contents before the script runs", async () => {
    const scene = new Scene();
    scene.answers = ['allowAlways'];
    let storedWhenSpawned: string[] = [];
    scene.behaviour = process => {
      storedWhenSpawned = [...scene.stored.values()];
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(
      [[...scene.stored], storedWhenSpawned],
      [[[SCRIPT, contentHashOf(BYTES)]], [contentHashOf(BYTES)]],
    );
  });

  it('F-2108 AC-12, AC-39: contents that match the stored hash run with no dialog, also after the file was touched', async () => {
    const scene = new Scene();
    scene.stored.set(SCRIPT, contentHashOf(BYTES));
    const result = await scene.execute(SCRIPT);
    deepStrictEqual([result, scene.asked, scene.spawned.length], [DONE, [], 1]);
  });

  it('F-2108 AC-14, AC-13: contents that differ from the stored hash are logged, and the dialog says they changed; Allow keeps the old entry', async () => {
    const scene = new Scene();
    scene.stored.set(SCRIPT, contentHashOf(OTHER_BYTES));
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.asked, scene.stored.get(SCRIPT), scene.logged()[0]],
      [
        DONE,
        [{path: SCRIPT, changed: true}],
        contentHashOf(OTHER_BYTES),
        "info: the pre-connection script's contents have changed since the last confirmation",
      ],
    );
  });

  it("F-2108 AC-14: Don't Ask Again on changed contents replaces the entry", async () => {
    const scene = new Scene();
    scene.stored.set(SCRIPT, contentHashOf(OTHER_BYTES));
    scene.answers = ['allowAlways'];
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.stored.get(SCRIPT), contentHashOf(BYTES));
  });

  it('F-2108 AC-17: a path that starts with ~/ is shown, stored and run expanded against the home folder', async () => {
    const scene = new Scene();
    const expanded = `${HOME}/bin/renew.sh`;
    scene.files.set(expanded, BYTES);
    scene.present.add(path.resolve(expanded));
    scene.answers = ['allowAlways'];
    await scene.execute('~/bin/renew.sh');
    deepStrictEqual(
      [
        scene.asked[0]?.path,
        [...scene.stored.keys()],
        scene.spawned[0]?.program,
      ],
      [expanded, [expanded], path.resolve(expanded)],
    );
  });

  it('F-2108 AC-18: a relative path that does not exist fails as not found and is named as written', async () => {
    const scene = new Scene();
    const result = await scene.execute('missing.sh');
    deepStrictEqual(
      [result, scene.spawned, scene.logged()],
      [
        failedWith('script not found: missing.sh'),
        [],
        failureLines('script not found: missing.sh'),
      ],
    );
  });

  it('F-2108 AC-19, AC-21: a script that exits with a status fails the connect with it, and the log has the output, the error and the summary', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.printLine('about to fail\n');
      process.end(1);
    };
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.logged().slice(1)],
      [
        failedWith('non-zero exit code 1'),
        [
          'info: [preconnect] about to fail',
          ...failureLines('non-zero exit code 1'),
        ],
      ],
    );
  });

  it('F-2108 AC-24: a script ended by a signal fails with the signal detail', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.end(undefined);
    };
    deepStrictEqual(
      await scene.execute(SCRIPT),
      failedWith('ended by a signal'),
    );
  });

  it("F-2108 AC-25: a file that cannot be started fails with the system's message", async () => {
    const scene = new Scene();
    scene.spawnError = new Error(`spawn ${SCRIPT} EACCES`);
    deepStrictEqual(
      [await scene.execute(SCRIPT), scene.logged().slice(1)],
      [
        failedWith(`spawn ${SCRIPT} EACCES`),
        failureLines(`spawn ${SCRIPT} EACCES`),
      ],
    );
  });

  it('F-2108 AC-26: a missing absolute path is asked about first, and then fails as not found', async () => {
    const scene = new Scene();
    scene.files.delete(SCRIPT);
    scene.present.delete(SCRIPT);
    deepStrictEqual(
      [await scene.execute(SCRIPT), scene.asked.length],
      [failedWith(`script not found: ${SCRIPT}`), 1],
    );
  });

  it('F-2108 AC-26: the system that cannot examine the path fails with its message', async () => {
    const scene = new Scene();
    const step = preconnectStep({
      setting: () => SCRIPT,
      onRunning: () => undefined,
      prompting: question => question,
      ports: {
        readFile: () => Promise.resolve(BYTES),
        exists: () => Promise.reject(new Error('EACCES: permission denied')),
        spawner: () => Promise.reject(new Error('not reached')),
        environment: {},
        workingDirectory: WORK,
        home: HOME,
        platform: 'linux',
        approvals: {
          hashFor: () => undefined,
          remember: () => Promise.resolve(),
        },
        dialog: {askUser: () => Promise.resolve('allow')},
        logger: createLogger(scene.sink, {minimumLevel: (): Level => 'info'}),
        recordHint: () => undefined,
      },
    });
    deepStrictEqual(
      await step(INPUT, scene.abort.signal),
      failedWith('EACCES: permission denied'),
    );
  });

  it('F-2108 AC-27: a value that is not a path fails with the reason naming the host and the kind, and no dialog is shown', async () => {
    const scene = new Scene();
    const result = await scene.execute({[ALIAS]: 7});
    deepStrictEqual(
      [result, scene.asked, scene.phases, scene.logged()],
      [
        {
          kind: 'failed',
          failure: {
            kind: 'preconnectFailed',
            reason: {
              id: 'preconnectNotAPath',
              values: [ALIAS, {id: 'preconnectValueNumber', values: []}],
            },
          },
        },
        [],
        ['running'],
        failureLines(
          'The value of remote.SSH.preconnect for "dev" is a number, not the path of a script',
        ),
      ],
    );
  });

  /** The failure of the unsupported script type, which Windows shows after the question and the existence check. */
  const UNSUPPORTED_FAILURE = {
    kind: 'failed',
    failure: {kind: 'preconnectFailed', reason: {id: 'S153', values: []}},
  };

  it('(c2108-not-ps1-after-allow) F-2108 AC-28: on Windows a file that does not end in .ps1 is asked about first, and after Allow fails with the unsupported-script-type text and starts nothing', async () => {
    const scene = new Scene();
    scene.platform = 'windows';
    scene.files.set(WINDOWS_SHELL_SCRIPT, BYTES);
    scene.present.add(programPath(WINDOWS_SHELL_SCRIPT, WORK));
    const result = await scene.execute(WINDOWS_SHELL_SCRIPT);
    deepStrictEqual(
      [result, scene.asked, scene.spawned, scene.hints, scene.logged()],
      [
        UNSUPPORTED_FAILURE,
        [{path: WINDOWS_SHELL_SCRIPT, changed: false}],
        [],
        [
          {
            status: 'PreconnectScriptFailure',
            message: `The pre-connect script has failed (${UNSUPPORTED})`,
            mitigations: MITIGATIONS,
            resources: [],
          },
        ],
        failureLines(UNSUPPORTED),
      ],
    );
  });

  it('(c2108-not-ps1-skip) F-2108 AC-28: on Windows a declined question for a file that does not end in .ps1 runs no check, shows nothing and starts nothing', async () => {
    const scene = new Scene();
    scene.platform = 'windows';
    scene.answers = ['skip'];
    scene.present.add(programPath(WINDOWS_SHELL_SCRIPT, WORK));
    const result = await scene.execute(WINDOWS_SHELL_SCRIPT);
    deepStrictEqual(
      [result, scene.asked.length, scene.spawned, scene.hints],
      [DONE, 1, [], []],
    );
  });

  it('(c2108-not-ps1-stored) F-2108 AC-28: on Windows a stored confirmation skips the question, and the unsupported-script-type text still comes before any process', async () => {
    const scene = new Scene();
    scene.platform = 'windows';
    scene.stored.set(WINDOWS_SHELL_SCRIPT, contentHashOf(BYTES));
    scene.files.set(WINDOWS_SHELL_SCRIPT, BYTES);
    scene.present.add(programPath(WINDOWS_SHELL_SCRIPT, WORK));
    deepStrictEqual(
      [await scene.execute(WINDOWS_SHELL_SCRIPT), scene.asked, scene.spawned],
      [UNSUPPORTED_FAILURE, [], []],
    );
  });

  it('(c2108-relative) F-2108 AC-45: on Windows a relative path that does not resolve, ending in .ps1 or not, is asked about and then fails as not found, as configured, and never as the unsupported type', async () => {
    const results = [];
    for (const configured of ['missing.ps1', 'missing.cmd']) {
      const scene = new Scene();
      scene.platform = 'windows';
      results.push([
        await scene.execute(configured),
        scene.asked.map(question => question.path),
        scene.spawned,
        scene.logged(),
      ]);
    }
    deepStrictEqual(
      results,
      ['missing.ps1', 'missing.cmd'].map(configured => [
        failedWith(`script not found: ${configured}`),
        [configured],
        [],
        failureLines(`script not found: ${configured}`),
      ]),
    );
  });

  it('F-2108 AC-28: on Windows .ps1 is read without regard to case, so .PS1 is asked about as a script, and .ps1 with a stored confirmation runs', async () => {
    const asked = new Scene();
    asked.platform = 'windows';
    asked.answers = ['skip'];
    const upper = await asked.execute(WINDOWS_SCRIPT.replace('.ps1', '.PS1'));
    const stored = new Scene();
    stored.platform = 'windows';
    stored.stored.set(WINDOWS_SCRIPT, contentHashOf(BYTES));
    stored.files.set(WINDOWS_SCRIPT, BYTES);
    stored.present.add(programPath(WINDOWS_SCRIPT, WORK));
    const started = await stored.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      [
        upper,
        asked.asked.map(question => question.path),
        started,
        stored.asked,
        stored.spawned.length,
      ],
      [DONE, [WINDOWS_SCRIPT.replace('.ps1', '.PS1')], DONE, [], 1],
    );
  });

  /** A Windows scene whose script `configured` is stored as confirmed and present, so that the step goes on to spawn it. */
  function windowsScene(configured: string): {scene: Scene; program: string} {
    const scene = new Scene();
    scene.platform = 'windows';
    const program = path.resolve(WORK, configured);
    scene.files.set(configured, BYTES);
    scene.stored.set(configured, contentHashOf(BYTES));
    scene.present.add(program);
    return {scene, program};
  }

  it('(c5278-system-root-case) F-2108 7.E1: on Windows a SYSTEMROOT of another letter case is read as SystemRoot (ADR-0018)', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.environment = {SYSTEMROOT: 'D:\\WinNT'};
    await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      scene.spawned[0]?.program,
      'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });

  it('(c5167-argv) F-2108 7.E1: on Windows the script runs through powershell.exe -NoProfile -NonInteractive -Command with the wrapper, the path in one environment variable, the editor’s folder as working directory and no execution policy', async () => {
    const {scene, program} = windowsScene(WINDOWS_SCRIPT);
    await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(scene.spawned, [
      {
        program:
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        programArguments: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `& 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -NoProfile -NonInteractive -Command '${POWERSHELL_WRAPPER.replaceAll("'", "''")}'; exit $LASTEXITCODE`,
        ],
        environment: {PATH: '/usr/bin', [PATH_VARIABLE]: program},
        cwd: WORK,
      },
    ]);
  });

  it('(c5492-outer) F-2108 AC-34: on Windows the process the host starts is an outer PowerShell that runs the inner one by its full path with the wrapper unchanged and exits with its code, so that the inner is the host’s grandchild; no script path and no double quote is in the command', async () => {
    const {scene, program} = windowsScene(WINDOWS_SCRIPT);
    await scene.execute(WINDOWS_SCRIPT);
    const command = scene.spawned[0]?.programArguments.at(-1) ?? '';
    const head =
      "& 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -NoProfile -NonInteractive -Command '";
    const tail = "'; exit $LASTEXITCODE";
    deepStrictEqual(
      [
        command.startsWith(head),
        command.endsWith(tail),
        command
          .slice(head.length, command.length - tail.length)
          .replaceAll("''", "'"),
        command.includes('"'),
        command.includes(program),
        scene.spawned[0]?.programArguments.slice(0, 3),
      ],
      [
        true,
        true,
        POWERSHELL_WRAPPER,
        false,
        false,
        ['-NoProfile', '-NonInteractive', '-Command'],
      ],
    );
  });

  it('(c5492-no-double-quote) F-2108 AC-34: the wrapper holds no double quote, which Windows PowerShell 5.1 does not escape when it passes the wrapper to the inner PowerShell as an argument', () => {
    deepStrictEqual(POWERSHELL_WRAPPER.includes('"'), false);
  });

  it('(c5492-quoting) F-2108 AC-34: the inner path is quoted with its single quotes doubled, whatever the system folder is called', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.environment = {PATH: '/usr/bin', SystemRoot: "D:\\Win'dows"};
    await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      scene.spawned[0]?.programArguments
        .at(-1)
        ?.startsWith(
          "& 'D:\\Win''dows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -NoProfile",
        ),
      true,
    );
  });

  it('(c2108-wrapper) F-2108 AC-44: the wrapper reads the path from its variable first and removes the variable, holds no path and no execution-policy change, and catches the security refusal alone', () => {
    deepStrictEqual(
      [
        POWERSHELL_WRAPPER.startsWith(
          `$target = $env:${PATH_VARIABLE}; Remove-Item Env:${PATH_VARIABLE};`,
        ),
        /\bBypass\b|Set-ExecutionPolicy|-ExecutionPolicy/iu.test(
          POWERSHELL_WRAPPER,
        ),
        POWERSHELL_WRAPPER.match(/catch \[[^\]]+\]/gu),
        POWERSHELL_WRAPPER.includes(`'${REFUSAL_MARKER}'`),
      ],
      [
        true,
        false,
        ['catch [System.Management.Automation.PSSecurityException]'],
        true,
      ],
    );
  });

  it('(c5167-system-root) F-2108 7.E1: on Windows PowerShell is started by its full path under the SystemRoot of the environment', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.environment = {SystemRoot: 'D:\\WinNT'};
    await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      scene.spawned[0]?.program,
      'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });

  it('(c5167-system-root) F-2108 7.E1: on Windows with no SystemRoot PowerShell is started from C:\\Windows, never by a bare name', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.environment = {};
    await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      scene.spawned[0]?.program,
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });

  it('(c5167-argv) F-2108 7.E1: on Windows a path with a space and an ampersand travels in the variable alone, unchanged, and no argument holds it', async () => {
    const awkward = 'C:\\my scripts\\a&b.ps1';
    const {scene, program} = windowsScene(awkward);
    await scene.execute(awkward);
    deepStrictEqual(
      [
        scene.spawned[0]?.environment[PATH_VARIABLE],
        scene.spawned[0]?.programArguments.some(argument =>
          argument.includes(program),
        ),
      ],
      [program, false],
    );
  });

  it('(c5167-detail) F-2108 AC-19: on Windows an exit of 1 keeps the detail non-zero exit code 1, and PowerShell’s message reaches the log as the stderr line', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.behaviour = process => {
      process.complain('File C:\\s\\pre.ps1 cannot be loaded.');
      process.end(1);
    };
    const result = await scene.execute(WINDOWS_SCRIPT);
    deepStrictEqual(
      [result, scene.logged()],
      [
        failedWith('non-zero exit code 1'),
        [
          `info: running the pre-connection script ${WINDOWS_SCRIPT}`,
          'info: [preconnect (stderr)] File C:\\s\\pre.ps1 cannot be loaded.',
          ...failureLines('non-zero exit code 1'),
        ],
      ],
    );
  });

  it('(c2108-refused) F-2108 AC-44: on Windows an exit of 1 whose standard error holds the refusal line fails with PowerShell’s text after the marker, trimmed', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    const refusal =
      'File C:\\s\\pre.ps1 cannot be loaded. The file C:\\s\\pre.ps1 is not digitally signed.';
    scene.behaviour = process => {
      process.complain(`${REFUSAL_MARKER}${refusal}  \r\n`);
      process.end(1);
    };
    deepStrictEqual(await scene.execute(WINDOWS_SCRIPT), failedWith(refusal));
  });

  it('(c2108-refused) F-2108 AC-44: the refusal line is read across chunks of standard error, and only a line that starts with the marker counts', async () => {
    const {scene} = windowsScene(WINDOWS_SCRIPT);
    scene.behaviour = process => {
      process.complain('noise before\n');
      process.complain(`${REFUSAL_MARKER}not signed`);
      process.complain(' for this system\nnoise after\n');
      process.end(1);
    };
    const split = await scene.execute(WINDOWS_SCRIPT);
    const inside = windowsScene(WINDOWS_SCRIPT).scene;
    inside.behaviour = process => {
      process.complain(`say ${REFUSAL_MARKER}not a refusal\n`);
      process.end(1);
    };
    deepStrictEqual(
      [split, await inside.execute(WINDOWS_SCRIPT)],
      [
        failedWith('not signed for this system'),
        failedWith('non-zero exit code 1'),
      ],
    );
  });

  it('(c2108-refused) F-2108 AC-44: a non-zero exit without the marker keeps its code, a marker with no text counts for nothing, and a script that exits 0 is not failed by one', async () => {
    const results = [];
    for (const [text, status] of [
      ['an ordinary error\n', 3],
      [`${REFUSAL_MARKER}\n`, 1],
      [`${REFUSAL_MARKER}printed by the script\n`, 0],
    ] as const) {
      const {scene} = windowsScene(WINDOWS_SCRIPT);
      scene.behaviour = process => {
        process.complain(text);
        process.end(status);
      };
      results.push(await scene.execute(WINDOWS_SCRIPT));
    }
    deepStrictEqual(results, [
      failedWith('non-zero exit code 3'),
      failedWith('non-zero exit code 1'),
      DONE,
    ]);
  });

  it('(c2108-refused) F-2108 AC-44: the marker is Windows only: a script on Linux that writes it keeps the exit code as the detail', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.complain(`${REFUSAL_MARKER}forged\n`);
      process.end(1);
    };
    deepStrictEqual(
      await scene.execute(SCRIPT),
      failedWith('non-zero exit code 1'),
    );
  });

  it('(c5167-posix) F-2108 AC-19: on Linux the script is spawned as it is, with no arguments, and an exit of 1 keeps the detail', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.end(1);
    };
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [scene.spawned, result],
      [
        [
          {
            program: SCRIPT,
            programArguments: [],
            environment: {PATH: '/usr/bin'},
            cwd: WORK,
          },
        ],
        failedWith('non-zero exit code 1'),
      ],
    );
  });

  it('F-2108 AC-28: on Windows a file named only .ps1 has no extension, is asked about, and is refused after Allow', async () => {
    const scene = new Scene();
    scene.platform = 'windows';
    scene.present.add(programPath(WINDOWS_BARE_EXTENSION, WORK));
    deepStrictEqual(
      [
        await scene.execute(WINDOWS_BARE_EXTENSION),
        scene.asked.map(question => question.path),
        scene.spawned,
      ],
      [UNSUPPORTED_FAILURE, [WINDOWS_BARE_EXTENSION], []],
    );
  });

  it('F-2108 AC-28: the .ps1 rule is Windows only: a .sh script on Linux and on macOS is asked about', async () => {
    const results = [];
    for (const platform of ['linux', 'macOS'] as const) {
      const scene = new Scene();
      scene.platform = platform;
      scene.answers = ['skip'];
      results.push([
        await scene.execute(SCRIPT),
        scene.asked.map(question => question.path),
      ]);
    }
    deepStrictEqual(results, [
      [DONE, [SCRIPT]],
      [DONE, [SCRIPT]],
    ]);
  });

  it("F-2108 AC-35: a stored script that cannot be read fails with the system's message, with no dialog, and the entry stays", async () => {
    const scene = new Scene();
    scene.stored.set(SCRIPT, contentHashOf(BYTES));
    scene.files.set(
      SCRIPT,
      new Error(`ENOENT: no such file or directory, open '${SCRIPT}'`),
    );
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.asked, scene.stored.size],
      [
        failedWith(`ENOENT: no such file or directory, open '${SCRIPT}'`),
        [],
        1,
      ],
    );
  });

  it("F-2108 AC-36: Don't Ask Again on a script that cannot be read stores nothing and runs nothing", async () => {
    const scene = new Scene();
    scene.answers = ['allowAlways'];
    scene.files.set(SCRIPT, new Error('EACCES: permission denied'));
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.stored.size, scene.spawned.length],
      [failedWith('EACCES: permission denied'), 0, 0],
    );
  });

  it('F-2108 AC-37: a path with a space is shown and run unchanged', async () => {
    const scene = new Scene();
    const spaced = path.resolve('/my scripts/renew it.sh');
    scene.files.set(spaced, BYTES);
    scene.present.add(spaced);
    await scene.execute(spaced);
    deepStrictEqual(
      [scene.asked[0]?.path, scene.spawned[0]?.program],
      [spaced, spaced],
    );
  });

  it('F-2108 BR-3: a relative path is run from the working directory, not looked up on the search path', async () => {
    const scene = new Scene();
    const resolved = path.resolve(WORK, 'bin/renew.sh');
    scene.files.set('bin/renew.sh', BYTES);
    scene.present.add(resolved);
    await scene.execute('bin/renew.sh');
    deepStrictEqual(scene.spawned[0]?.program, resolved);
  });

  it('F-2108 AC-38: the input is closed at once, so a script that reads gets the end of input', async () => {
    const scene = new Scene();
    let closedAtStart = false;
    scene.behaviour = process => {
      closedAtStart = process.inputEnded;
      process.end(0);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(closedAtStart, true);
  });

  it('F-2108 AC-42: the connect that stops waiting while the script runs fails without killing it, and a later end changes nothing', async () => {
    const scene = new Scene();
    scene.behaviour = () => undefined;
    const running = scene.execute(SCRIPT);
    await new Promise(resolve => setTimeout(resolve, 5));
    scene.abort.abort();
    const result = await running;
    scene.processes[0]?.end(1);
    deepStrictEqual(
      [result, scene.processes[0]?.killed, scene.logged().slice(1)],
      [
        {kind: 'failed', failure: {kind: 'preconnectFailed'}},
        false,
        [
          'info: the pre-connection step stopped waiting; the script is left to finish',
        ],
      ],
    );
  });

  it('F-2108 AC-42: a connect that stopped waiting before the script was started starts nothing', async () => {
    const scene = new Scene();
    scene.abort.abort();
    deepStrictEqual(
      [await scene.execute(SCRIPT), scene.spawned.length, scene.logged()],
      [{kind: 'failed', failure: {kind: 'preconnectFailed'}}, 0, []],
    );
  });

  it('F-2108 AC-42: a connect that stops waiting while the script is being started fails at once and leaves it running', async () => {
    const scene = new Scene();
    scene.behaviour = () => undefined;
    scene.abortOnSpawn = true;
    deepStrictEqual(
      [await scene.execute(SCRIPT), scene.processes[0]?.killed],
      [{kind: 'failed', failure: {kind: 'preconnectFailed'}}, false],
    );
  });

  it('F-2108 AC-42: a connect that stopped waiting while the dialog is open runs nothing when Allow comes later', async () => {
    const scene = new Scene();
    scene.answers = ['aborted'];
    const result = await scene.execute(SCRIPT);
    deepStrictEqual(
      [result, scene.spawned.length, scene.logged()],
      [{kind: 'failed', failure: {kind: 'preconnectFailed'}}, 0, []],
    );
  });

  it('F-2108 AC-33: the alias of a typed user@host:port is the host alone (BR-2)', async () => {
    const scene = new Scene();
    const result = await scene.execute(
      {boxhost: SCRIPT},
      {...INPUT, target: {kind: 'plain', text: 'alex@boxhost:2222'}},
    );
    deepStrictEqual([result, scene.asked.length], [DONE, 1]);
  });

  it('F-2108 AC-30: a reconnection does not run the step, so it is not failed by it', async () => {
    const {recording, options} = setup();
    const scene = new Scene();
    scene.answers = [];
    const result = await connect(
      {...INPUT, attempt: 2, isReconnection: true},
      steps(recording, {
        preconnect: () =>
          Promise.resolve().then(() => {
            scene.prompts += 1;
            return {
              kind: 'failed' as const,
              failure: {kind: 'preconnectFailed' as const},
            };
          }),
      }),
      options,
    );
    deepStrictEqual(['connected' in result, scene.prompts], [true, 0]);
  });

  const MITIGATIONS = [
    {id: 'S155', values: ['remote.SSH.preconnect']},
    {id: 'S059', values: []},
    {id: 'S019', values: ['[preconnect]']},
  ];

  it('F-2108 AC-20: a script that exits with 1 leaves the hint PreconnectScriptFailure with the text of the log line and the three mitigations in order', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.end(1);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.hints, [
      {
        status: 'PreconnectScriptFailure',
        message: 'The pre-connect script has failed (non-zero exit code 1)',
        mitigations: MITIGATIONS,
        resources: [],
      },
    ]);
  });

  it('F-2108 AC-24: a script ended by a signal leaves the hint with that detail', async () => {
    const scene = new Scene();
    scene.behaviour = process => {
      process.end(undefined);
    };
    await scene.execute(SCRIPT);
    deepStrictEqual(
      scene.hints.map(hint => hint.message),
      ['The pre-connect script has failed (ended by a signal)'],
    );
  });

  it('F-2108 AC-25, AC-26: a script the system cannot start, and one that is not there, leave the hint with the system’s text', async () => {
    const refused = new Scene();
    refused.spawnError = new Error(`spawn ${SCRIPT} EACCES`);
    await refused.execute(SCRIPT);
    const missing = new Scene();
    missing.present.delete(SCRIPT);
    await missing.execute(SCRIPT);
    deepStrictEqual(
      [...refused.hints, ...missing.hints].map(hint => hint.message),
      [
        `The pre-connect script has failed (spawn ${SCRIPT} EACCES)`,
        `The pre-connect script has failed (script not found: ${SCRIPT})`,
      ],
    );
  });

  it('F-2108 AC-20: a script that works leaves no hint', async () => {
    const scene = new Scene();
    await scene.execute(SCRIPT);
    deepStrictEqual(scene.hints, []);
  });
});
