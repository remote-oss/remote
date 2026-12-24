import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describePosixClientPaths} from './platform-scope.ts';
import {
  consoleEcho,
  consoleFileOf,
  keepLeftoverLogs,
  keepRunLogs,
  reportRunLogs,
  uploadableName,
} from './launch-logs.ts';

/** The program's own file, run as the platform workflow runs it. */
const PROGRAM = fileURLToPath(new URL('launch-logs.ts', import.meta.url));

/** Writes `text` at `file` below `folder`, making its folders. */
function writeBelow(folder: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(folder, file)), {recursive: true});
  writeFileSync(path.join(folder, file), text);
}

/** The files below `folder`, each by its path below it with its text, sorted; none when the folder is not there. */
function filesBelow(folder: string): Array<[string, string]> {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map((entry): [string, string] => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(folder, file), readFileSync(file, 'utf8')];
    })
    .sort(([first], [second]) => first.localeCompare(second));
}

/** A printed line without the system's reason at its end (`: ENOTDIR: not a directory, …`), which differs by system. */
function withoutReason(line: string): string {
  return line.replace(/: E[A-Z]+: .*$/u, '');
}

/** Runs `body` with the process's output and the console's lines kept from the job's log, and gives each. */
function withProcessOutput(body: () => void): {
  written: string[];
  logged: string[];
} {
  const written: string[] = [];
  const logged: string[] = [];
  const previousWrite = process.stdout.write.bind(process.stdout);
  const {log} = console;
  process.stdout.write = (chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  };
  console.log = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(' '));
  };
  try {
    body();
  } finally {
    process.stdout.write = previousWrite;
    console.log = log;
  }
  return {written, logged};
}

/** A window's Remote - SSH output channel in writeRun, by its path below the run folder. */
const SSH_CHANNEL = path.join(
  'user-data-local',
  'logs',
  '20261209T1',
  'window1',
  'exthost',
  'output_logging_20261209T2',
  '1-Remote - SSH.log',
);

/** The files a run of the launches `local` and `remote` leaves: four kept, four not. */
function writeRun(runFolder: string): void {
  writeBelow(
    runFolder,
    'local/agent/local.events.jsonl',
    '{"event":"activated"}\n',
  );
  writeBelow(runFolder, 'remote.console.txt', '  1 passing (1s)\n');
  writeBelow(
    runFolder,
    'user-data-local/logs/20261209T1/main.log',
    'started\n',
  );
  writeBelow(
    runFolder,
    'user-data-local/logs/20261209T1/renderer.log',
    'window\n',
  );
  writeBelow(runFolder, SSH_CHANNEL, 'debug1: Connecting to host\n');
  writeBelow(
    runFolder,
    path.join(path.dirname(SSH_CHANNEL), '2-Tasks.log'),
    'task\n',
  );
  writeBelow(runFolder, 'user-data-local/User/settings.json', '{}\n');
  writeBelow(runFolder, 'local-record.jsonl', '{}\n');
}

/** The four kept files of writeRun, by their path below a run's kept folder. */
const KEPT_RUN: Array<[string, string]> = [
  [
    path.join('local', 'agent', 'local.events.jsonl'),
    '{"event":"activated"}\n',
  ],
  ['remote.console.txt', '  1 passing (1s)\n'],
  [path.join('user-data-local', 'logs', '20261209T1', 'main.log'), 'started\n'],
  [SSH_CHANNEL, 'debug1: Connecting to host\n'],
];

describe('launch-logs (#5035)', () => {
  let base = '';
  let kept = '';

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'launch-logs-'));
    kept = path.join(base, 'kept');
  });

  afterEach(() => {
    rmSync(base, {recursive: true, force: true});
  });

  it("keeps a run folder's agent events, main logs, launches' console output and windows' Remote - SSH output channels at their paths below the run folder's name, and nothing else", () => {
    const runFolder = path.join(base, 'acceptance-1-1-windows-Ab12');
    writeRun(runFolder);
    deepStrictEqual(
      {
        outcome: keepRunLogs(runFolder, kept),
        files: filesBelow(path.join(kept, 'acceptance-1-1-windows-Ab12')),
      },
      {
        outcome: {copied: KEPT_RUN.map(([file]) => file), failed: []},
        files: KEPT_RUN,
      },
    );
  });

  // No Windows file name holds a character upload-artifact refuses: NTFS refuses each of them as well, and a window
  // named with one has its files keyed without it (tools/window-file-key.ts). So a Windows run folder never holds
  // such a file, and the row's file can be written on POSIX clients alone (#5379).
  describePosixClientPaths('a file name the upload refuses (#5328)', () => {
    it('#5328: a window whose name holds a character upload-artifact refuses has its events kept with that character percent-encoded, beside the others, and named as the run wrote them', () => {
      const runFolder = path.join(base, 'acceptance-1-1-macos-Ab12');
      writeRun(runFolder);
      const events = path.join(
        'containers-context',
        'agent',
        '${containerEnv:M}.events.jsonl',
      );
      writeBelow(runFolder, events, '{"event":"activated"}\n');
      deepStrictEqual(
        {
          outcome: keepRunLogs(runFolder, kept),
          files: filesBelow(path.join(kept, 'acceptance-1-1-macos-Ab12')),
        },
        {
          outcome: {
            copied: [events, ...KEPT_RUN.map(([file]) => file)],
            failed: [],
          },
          files: [
            [
              path.join(
                'containers-context',
                'agent',
                '${containerEnv%3AM}.events.jsonl',
              ),
              '{"event":"activated"}\n',
            ],
            ...KEPT_RUN,
          ],
        },
      );
    });
  });

  it('#5328: each character upload-artifact refuses in a path is written as % and its two hex digits, and no other character is, separators included', () => {
    deepStrictEqual(
      [
        uploadableName('a"b:c<d>e|f*g?h\ri\nj'),
        uploadableName(" %{}$!#&'()+,;=@[]^`~é"),
        uploadableName(path.join('local', 'agent', 'local.events.jsonl')),
        uploadableName(path.join('x', 'y:z.events.jsonl')),
      ],
      [
        'a%22b%3Ac%3Cd%3Ee%7Cf%2Ag%3Fh%0Di%0Aj',
        " %{}$!#&'()+,;=@[]^`~é",
        path.join('local', 'agent', 'local.events.jsonl'),
        path.join('x', 'y%3Az.events.jsonl'),
      ],
    );
  });

  it("#5817: keeps a window's output channel file named by its place and Remote - SSH alone, and no other channel's", () => {
    const runFolder = path.join(base, 'acceptance-1-1-linux-Ab12');
    const channels = path.dirname(SSH_CHANNEL);
    const names = [
      '12-Remote - SSH.log',
      'Remote - SSH.log',
      '1-Remote - SSH Tunnels.log',
      '1-Remote - SSH.log.old',
      'x1-Remote - SSH.log',
    ];
    for (const name of names) {
      writeBelow(runFolder, path.join(channels, name), `${name}\n`);
    }
    deepStrictEqual(keepRunLogs(runFolder, kept), {
      copied: [path.join(channels, '12-Remote - SSH.log')],
      failed: [],
    });
  });

  it('keeps nothing of a run folder that is gone, and makes no folder', () => {
    deepStrictEqual(
      {
        outcome: keepRunLogs(path.join(base, 'acceptance-gone-Ab12'), kept),
        made: existsSync(kept),
      },
      {outcome: {copied: [], failed: []}, made: false},
    );
  });

  it('names a file it cannot copy with its reason and still copies the others', () => {
    const runFolder = path.join(base, 'acceptance-1-1-windows-Ab12');
    writeRun(runFolder);
    writeBelow(
      kept,
      path.join('acceptance-1-1-windows-Ab12', 'local'),
      'a file',
    );
    const outcome = keepRunLogs(runFolder, kept);
    deepStrictEqual(
      {
        copied: outcome.copied,
        failed: outcome.failed.map(failure => failure.split(': ')[0]),
      },
      {
        copied: [
          'remote.console.txt',
          path.join('user-data-local', 'logs', '20261209T1', 'main.log'),
          SSH_CHANNEL,
        ],
        failed: [path.join('local', 'agent', 'local.events.jsonl')],
      },
    );
  });

  it('prints how many files it kept and each it could not, and keeps nothing when no folder is named', () => {
    const runFolder = path.join(base, 'acceptance-1-1-windows-Ab12');
    writeRun(runFolder);
    const lines: string[] = [];
    reportRunLogs(runFolder, undefined, line => lines.push(line));
    reportRunLogs(runFolder, '', line => lines.push(line));
    const unset = {lines: [...lines], made: existsSync(kept)};
    writeBelow(
      kept,
      path.join('acceptance-1-1-windows-Ab12', 'local'),
      'a file',
    );
    reportRunLogs(runFolder, kept, line => lines.push(line));
    deepStrictEqual(
      {
        unset,
        lines: lines.map(withoutReason),
      },
      {
        unset: {lines: [], made: false},
        lines: [
          `launch-logs: kept 3 files of ${runFolder} in ${kept}`,
          `launch-logs: not kept: ${path.join('local', 'agent', 'local.events.jsonl')}`,
        ],
      },
    );
  });

  it('prints on the console when no report is given', () => {
    const runFolder = path.join(base, 'acceptance-1-1-windows-Ab12');
    writeRun(runFolder);
    deepStrictEqual(
      withProcessOutput(() => {
        reportRunLogs(runFolder, kept);
      }),
      {
        written: [],
        logged: [`launch-logs: kept 4 files of ${runFolder} in ${kept}`],
      },
    );
  });

  it('prints why it kept nothing of a run folder it cannot read, and does not throw', () => {
    const runFolder = path.join(base, 'acceptance-1-1-windows-Ab12');
    writeFileSync(runFolder, 'not a folder');
    const lines: string[] = [];
    reportRunLogs(runFolder, kept, line => lines.push(line));
    deepStrictEqual(lines.map(withoutReason), [
      `launch-logs: nothing of ${runFolder} was kept`,
    ]);
  });

  it("keeps the files of each folder the run left, and none of another run's", () => {
    writeRun(path.join(base, 'acceptance-1-1-windows-Ab12'));
    writeRun(path.join(base, 'acceptance-1-1-windows-Cd34'));
    writeRun(path.join(base, 'acceptance-2-1-windows-Ef56'));
    const lines: string[] = [];
    keepLeftoverLogs(base, '1-1-windows', kept, line => lines.push(line));
    deepStrictEqual(
      {lines, kept: readdirSync(kept).sort()},
      {
        lines: [
          `launch-logs: kept 4 files of ${path.join(base, 'acceptance-1-1-windows-Ab12')} in ${kept}`,
          `launch-logs: kept 4 files of ${path.join(base, 'acceptance-1-1-windows-Cd34')} in ${kept}`,
        ],
        kept: ['acceptance-1-1-windows-Ab12', 'acceptance-1-1-windows-Cd34'],
      },
    );
  });

  it('says so when the run left no folder, or the base is not there', () => {
    const lines: string[] = [];
    keepLeftoverLogs(base, '1-1-windows', kept, line => lines.push(line));
    keepLeftoverLogs(path.join(base, 'none'), '1-1-windows', kept, line =>
      lines.push(line),
    );
    deepStrictEqual(lines, [
      `launch-logs: run 1-1-windows left no folder in ${base}`,
      `launch-logs: run 1-1-windows left no folder in ${path.join(base, 'none')}`,
    ]);
  });

  it("as a program, keeps the files of the job's run from the run base, and names its use without a folder", () => {
    writeRun(path.join(base, 'acceptance-7-2-macos-Ab12'));
    const environment = {
      ...process.env,
      GITHUB_RUN_ID: '7',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_JOB: 'macos',
      HARNESS_RUN_BASE: base,
    };
    const used = spawnSync(process.execPath, [PROGRAM, kept], {
      encoding: 'utf8',
      env: environment,
    });
    const bare = spawnSync(process.execPath, [PROGRAM], {
      encoding: 'utf8',
      env: environment,
    });
    deepStrictEqual(
      {
        used: [used.status, used.stdout],
        files: filesBelow(path.join(kept, 'acceptance-7-2-macos-Ab12')),
        bare: [bare.status, bare.stderr],
      },
      {
        used: [
          0,
          `launch-logs: kept 4 files of ${path.join(base, 'acceptance-7-2-macos-Ab12')} in ${kept}\n`,
        ],
        files: KEPT_RUN,
        bare: [2, 'usage: node tools/launch-logs.ts <folder>\n'],
      },
    );
  });
});

describe("a launch's console output (#5806)", () => {
  let runFolder = '';

  beforeEach(() => {
    runFolder = mkdtempSync(path.join(tmpdir(), 'launch-console-'));
  });

  afterEach(() => {
    rmSync(runFolder, {recursive: true, force: true});
  });

  it("writes each chunk to the job's log and appends it to the launch's console file, one attempt after the other", () => {
    const written: string[] = [];
    const reported: string[] = [];
    for (const attempt of ['  1 failing\n', '  1 passing (1s)\n']) {
      const echo = consoleEcho(
        runFolder,
        'local',
        chunk => written.push(chunk),
        line => reported.push(line),
      );
      echo('    ✔ a row\n');
      echo(attempt);
    }
    deepStrictEqual(
      {
        written,
        file: readFileSync(consoleFileOf(runFolder, 'local'), 'utf8'),
        reported,
      },
      {
        written: [
          '    ✔ a row\n',
          '  1 failing\n',
          '    ✔ a row\n',
          '  1 passing (1s)\n',
        ],
        file: '    ✔ a row\n  1 failing\n    ✔ a row\n  1 passing (1s)\n',
        reported: [],
      },
    );
  });

  it("keeps no file for a run with no folder, and still writes to the job's log", () => {
    const written: string[] = [];
    const reported: string[] = [];
    const echo = consoleEcho(
      '',
      'local',
      chunk => written.push(chunk),
      line => reported.push(line),
    );
    echo('  1 passing (1s)\n');
    deepStrictEqual(
      {written, reported, made: existsSync(consoleFileOf('', 'local'))},
      {written: ['  1 passing (1s)\n'], reported: [], made: false},
    );
  });

  it("writes to the process's output and says a file it cannot append to on the console when no write or report is given", () => {
    const blocked = path.join(runFolder, 'a file');
    writeFileSync(blocked, '');
    const output = withProcessOutput(() => {
      consoleEcho(blocked, 'local')('  1 passing (1s)\n');
    });
    deepStrictEqual(
      {written: output.written, logged: output.logged.map(withoutReason)},
      {
        written: ['  1 passing (1s)\n'],
        logged: [
          `launch-logs: ${consoleFileOf(blocked, 'local')} keeps no more of the launch's output`,
        ],
      },
    );
  });

  it("says once that a file it cannot append to keeps no more, and goes on writing to the job's log", () => {
    const blocked = path.join(runFolder, 'a file');
    writeFileSync(blocked, '');
    const written: string[] = [];
    const reported: string[] = [];
    const echo = consoleEcho(
      blocked,
      'local',
      chunk => written.push(chunk),
      line => reported.push(line),
    );
    echo('    ✔ a row\n');
    echo('  1 passing (1s)\n');
    deepStrictEqual(
      {written, reported: reported.map(withoutReason)},
      {
        written: ['    ✔ a row\n', '  1 passing (1s)\n'],
        reported: [
          `launch-logs: ${consoleFileOf(blocked, 'local')} keeps no more of the launch's output`,
        ],
      },
    );
  });
});
