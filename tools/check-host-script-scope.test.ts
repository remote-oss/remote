import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  type ExpectedScope,
  expectedScopeOf,
  type FileScope,
  HELPER_ROWS,
  jobsOf,
  LISTED_SKIPS,
  problemsOf,
  reportScope,
  SCOPE_FILE,
  scopeOf,
  unitTestFiles,
  type WorkflowJob,
  workflowsUnder,
} from './check-host-script-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';

const FILE = 'packages/lib-server/test/unit/sample.test.ts';

const RUNNER_IMPORT = "import {runScript} from './fake-host.ts';\n";

const RUNNER_LIST =
  'runScript, shellChannel, localChannel, localProcesses, localExecServer, localExecServer, nodeProcessSpawner, localHostChannel, tools/acceptance-clients.ts, tools/script-machine.ts) and starts no shell (sh, /bin/sh, bash) through node:child_process, nor a host script of the product (RELAY_HOST_SCRIPT, RELAY_IPC_SCRIPT, RELAY_TEXT) through process.execPath';

/** A scope of `file` with the fields `fields` changes. */
function scopeWith(fields: Partial<FileScope>, file = FILE): FileScope {
  return {
    file,
    hostScriptCalls: 0,
    hostScriptRows: 0,
    posixPathCalls: 0,
    posixPathRows: 0,
    playedHostCalls: 0,
    playedHostRows: 0,
    windowsClientCalls: 0,
    windowsClientRows: 0,
    runnerImported: false,
    startsPwsh: false,
    platformSkips: [],
    rowTitles: [],
    ...fields,
  };
}

/** A scope file's expectations with the fields `fields` changes. */
function expectedWith(fields: Partial<ExpectedScope>): ExpectedScope {
  return {
    rows: {},
    posixClientPaths: {},
    playedWindowsHosts: {},
    windowsClientRuns: {},
    ...fields,
  };
}

/** A job on `runsOn` whose steps run `runs`. */
function jobOn(runsOn: string, runs: string[]): WorkflowJob {
  return {runsOn: JSON.stringify(runsOn), runs};
}

describe('check-host-script-scope (card #4121)', () => {
  describe('what a file holds', () => {
    it('#4120: the rows of every use of each helper are counted, nested suites and specify and test rows too', () => {
      const text = `${RUNNER_IMPORT}
describeHostScriptRuns('one', () => {
  it('a', () => {});
  describe('inner', () => {
    specify('b', () => {});
    test('c', () => {});
  });
});
describe('outside', () => {
  it('d', () => {});
  describeHostScriptRuns('two', () => {
    it('e', () => {});
  });
  describePosixClientPaths('three', () => {
    it('f', () => {});
    it('g', () => {});
  });
});
`;
      const scope = scopeOf(FILE, text);
      deepStrictEqual(
        [
          scope.hostScriptCalls,
          scope.hostScriptRows,
          scope.posixPathCalls,
          scope.posixPathRows,
          scope.runnerImported,
        ],
        [2, 4, 1, 2, true],
      );
    });

    it('#5763: the rows of every played Windows host suite are counted and a Windows client skips them, and pwsh is started only through a process starter that names it as a literal', () => {
      /** The played host facts of `text`. */
      function playedOf(text: string): unknown[] {
        const scope = scopeOf(FILE, text);
        return [
          scope.playedHostCalls,
          scope.playedHostRows,
          scope.startsPwsh,
          scope.rowTitles,
        ];
      }
      const suites = `describePlayedWindowsHost('one', () => {
  it('a', () => {});
  describe('inner', () => {
    it('b', () => {});
  });
});
describePlayedWindowsHost('two', () => {
  it('c', () => {});
});
`;
      deepStrictEqual(
        [
          playedOf(
            `import {spawnSync as run} from 'node:child_process';\nrun('pwsh', []);\n${suites}`,
          ),
          playedOf(
            `import {execFile} from 'node:child_process';\nconst program = 'pwsh';\nexecFile(program, []);\n${suites}`,
          ),
          playedOf(`import {spawn} from 'node:other';\nspawn('pwsh', []);\n`),
        ],
        [
          [
            2,
            3,
            true,
            [
              {title: 'a', onWindows: false},
              {title: 'b', onWindows: false},
              {title: 'c', onWindows: false},
            ],
          ],
          [
            2,
            3,
            false,
            [
              {title: 'a', onWindows: false},
              {title: 'b', onWindows: false},
              {title: 'c', onWindows: false},
            ],
          ],
          [0, 0, false, []],
        ],
      );
    });

    it('#4120: a row with a literal title is known with whether a Windows client runs it, and one with a computed title is not known', () => {
      const text = `describe('s', () => {
  it('runs', () => {});
  it(\`runs too\`, () => {});
  it(\`computed \${1}\`, () => {});
  describeHostScriptRuns('h', () => {
    it('scoped', () => {});
  });
  describePosixClientPaths('p', () => {
    it('path', () => {});
  });
  describe.skip('k', () => {
    it('skipped', () => {});
  });
  xdescribe('x', () => {
    it('crossed', () => {});
  });
});
`;
      deepStrictEqual(scopeOf(FILE, text).rowTitles, [
        {title: 'runs', onWindows: true},
        {title: 'runs too', onWindows: true},
        {title: 'scoped', onWindows: false},
        {title: 'path', onWindows: false},
        {title: 'skipped', onWindows: false},
        {title: 'crossed', onWindows: false},
      ]);
    });

    it('#4120 (a): a runner is a named import of a listed module, read relative to the file or by its package, under any local name, and any named import of a module listed whole', () => {
      deepStrictEqual(
        [
          "import {runScript} from './fake-host.ts';",
          "import {runScript as run} from './fake-host.ts';",
          "import {localChannel} from 'lib-host';",
          "import {writeClients} from '../../../../tools/acceptance-clients.ts';",
          "import {buildMachine} from '../../../../tools/script-machine.ts';",
          "import {runScript} from './other-host.ts';",
          "import {blockOf} from './fake-host.ts';",
          "import * as host from './fake-host.ts';",
          "import fakeHost from './fake-host.ts';",
          "import './fake-host.ts';",
        ].map(line => scopeOf(FILE, line).runnerImported),
        [true, true, true, true, true, false, false, false, false, false],
      );
    });

    it('#4120 (a): node:child_process is a runner only through a call that starts a literal shell, under any local name, or the product’s host script through process.execPath in a file that imports it', () => {
      const starters =
        "import {execFile as run, spawn, spawnSync} from 'node:child_process';\n";
      const relayScript =
        "import {RELAY_HOST_SCRIPT} from '../../../remote-containers/src/relays/relay-host-script.ts';\n";
      deepStrictEqual(
        [
          starters,
          `${starters}spawnSync('sh', ['-c', 'exit 0']);`,
          `${starters}run('/bin/sh', ['-s']);`,
          `${starters}spawn(\`bash\`, []);`,
          `${starters}spawn('git', ['status']);`,
          `${starters}spawn(shell, ['-c', 'exit 0']);`,
          `${starters}spawn();`,
          "start('sh', []);",
          `${starters}spawn(process.execPath, ['relay-host.js']);`,
          `${starters}${relayScript}spawn(process.execPath, ['relay-host.js']);`,
          `${starters}${relayScript}spawn('node', ['relay-host.js']);`,
        ].map(text => scopeOf(FILE, text).runnerImported),
        [
          false,
          true,
          true,
          true,
          false,
          false,
          false,
          false,
          false,
          true,
          false,
        ],
      );
    });

    it('#4120 (b): a skip of a row or a suite under a test of the platform is a finding, with its line', () => {
      const text = `const POSIX = process.platform !== 'win32';
describe('s', () => {
  it('a', function () {
    if (process.platform === 'win32') {
      this.skip();
    }
  });
  it('b', function () {
    if (!POSIX) {
      this.skip();
    }
  });
  (process.platform === 'linux' ? it : it.skip)('c', () => {});
  if (os.platform() === 'win32') {
    xit('d', () => {});
  }
  if (!SYSTEM.posix) {
    describe.skip('e', () => {});
  }
});
`;
      deepStrictEqual(scopeOf(FILE, text).platformSkips, [
        `${FILE}:1: a platform fact of its own, not tools/platform-scope.ts's: POSIX`,
        `${FILE}:5: a skip under a platform test: this.skip`,
        `${FILE}:10: a skip under a platform test: this.skip`,
        `${FILE}:13: a skip under a platform test: it.skip`,
        `${FILE}:15: a skip under a platform test: xit`,
        `${FILE}:18: a skip under a platform test: describe.skip`,
      ]);
    });

    it('#4120 (b): a top-level constant read from the platform is a finding, and an imported fact or another constant is not', () => {
      const text = `import {KEEPS_MODES} from '../../../../tools/platform-scope.ts';
const HAS_GROUPS = process.platform !== 'win32';
export const PLATFORM = os.platform();
const MODE = KEEPS_MODES ? 0o600 : undefined;
let pending;
const [first] = [process.platform];
`;
      deepStrictEqual(scopeOf(FILE, text).platformSkips, [
        `${FILE}:2: a platform fact of its own, not tools/platform-scope.ts's: HAS_GROUPS`,
        `${FILE}:3: a platform fact of its own, not tools/platform-scope.ts's: PLATFORM`,
      ]);
    });

    it('#4120 (b): an early return under a test of the platform in a suite, a row or a hook is a finding, and one in any other function is not', () => {
      const text = `describe('s', () => {
  if (process.platform === 'win32') {
    return;
  }
  beforeEach(() => {
    if (process.platform === 'win32') return;
  });
  function pathOf(): string {
    if (process.platform === 'win32') {
      return 'C:';
    }
    return '/';
  }
  it('a', () => {
    [1].map(() => {
      if (process.platform === 'win32') {
        return 0;
      }
      return 1;
    });
  });
});
if (process.platform === 'win32') {
  setup(() => {
    if (process.platform === 'win32') return;
  });
}
rowsOf(table)(() => {
  if (process.platform === 'win32') return;
});
`;
      deepStrictEqual(scopeOf(FILE, text).platformSkips, [
        `${FILE}:3: a return under a platform test in a suite, row or hook`,
        `${FILE}:6: a return under a platform test in a suite, row or hook`,
      ]);
    });

    it('#4120 (b): a skip for another reason, a skip in the condition itself, and a platform test with no skip are no finding', () => {
      const text = `const OTHER = 0;
describe('s', () => {
  it('a', function () {
    if (process.getuid?.() === 0 || OTHER === 1) {
      this.skip();
    }
  });
  it('b', function () {
    if (it.skip === undefined && process.platform === 'win32') {
      deepStrictEqual(1, 1);
    }
    process.platform === 'win32' ? undefined : it.skip;
  });
});
`;
      deepStrictEqual(scopeOf(FILE, text).platformSkips, [
        `${FILE}:12: a skip under a platform test: it.skip`,
      ]);
    });
  });

  describe('the problems', () => {
    it('#4120 (a): a file that uses the host-script helper and imports no runner is a problem, one that uses only the path helper is not, and the helpers’ own rows are neither', () => {
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({hostScriptCalls: 1, hostScriptRows: 2}),
            scopeWith(
              {posixPathCalls: 1, posixPathRows: 1},
              'tools/paths.test.ts',
            ),
            scopeWith(
              {hostScriptCalls: 3, posixPathCalls: 2, posixPathRows: 9},
              HELPER_ROWS,
            ),
          ],
          expectedWith({
            rows: {[FILE]: 2},
            posixClientPaths: {
              'tools/paths.test.ts': {rows: 1, windowsBranch: ['b']},
            },
          }),
          [],
          {},
        ),
        [
          `${FILE}: uses describeHostScriptRuns but imports no shell runner (${RUNNER_LIST}`,
          'tools/paths.test.ts: no row "b" shows the Windows branch',
        ],
      );
    });

    it('#5763 (a), (c): a file that plays a Windows host and starts no pwsh is a problem, and a played count that differs from the scope file, or that the scope file names alone, is one', () => {
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({playedHostCalls: 1, playedHostRows: 2}),
            scopeWith(
              {playedHostCalls: 2, playedHostRows: 4, startsPwsh: true},
              'packages/a/test/unit/same.test.ts',
            ),
            scopeWith(
              {playedHostCalls: 1, playedHostRows: 1, startsPwsh: true},
              'packages/a/test/unit/new.test.ts',
            ),
          ],
          expectedWith({
            playedWindowsHosts: {
              [FILE]: 2,
              'packages/a/test/unit/same.test.ts': 4,
              'packages/a/test/unit/gone.test.ts': 3,
            },
          }),
          [],
          {},
        ),
        [
          `packages/a/test/unit/gone.test.ts: 0 played Windows host rows, and ${SCOPE_FILE} says 3`,
          `packages/a/test/unit/new.test.ts: 1 played Windows host rows, and ${SCOPE_FILE} says 0`,
          `${FILE}: uses describePlayedWindowsHost but starts no pwsh through node:child_process`,
        ],
      );
    });

    it('#5763: the rows of every Windows client suite are counted, and a count that differs from the scope file, or that the scope file names alone, is a problem', () => {
      deepStrictEqual(
        [
          [
            scopeOf(
              FILE,
              "describeWindowsClientRuns('one', () => {\n  it('a', () => {});\n  it('b', () => {});\n});\n",
            ),
          ].map(scope => [scope.windowsClientCalls, scope.windowsClientRows]),
          problemsOf(
            [
              scopeWith({windowsClientCalls: 1, windowsClientRows: 2}),
              scopeWith(
                {windowsClientCalls: 1, windowsClientRows: 3},
                'packages/a/test/unit/same.test.ts',
              ),
            ],
            expectedWith({
              windowsClientRuns: {
                [FILE]: 3,
                'packages/a/test/unit/same.test.ts': 3,
                'packages/a/test/unit/gone.test.ts': 1,
              },
            }),
            [],
            {},
          ),
        ],
        [
          [[1, 2]],
          [
            `packages/a/test/unit/gone.test.ts: 0 Windows client rows, and ${SCOPE_FILE} says 1`,
            `${FILE}: 2 Windows client rows, and ${SCOPE_FILE} says 3`,
          ],
        ],
      );
    });

    it('#4120 (b): skips beyond a file’s listed count are each a problem, a listed count the file no longer holds is one, and a count met is none', () => {
      const listed = [
        {file: FILE, count: 1, issue: '#1'},
        {file: 'tools/gone.test.ts', count: 2, issue: '#2'},
        {file: 'tools/met.test.ts', count: 1, issue: '#3'},
      ];
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({platformSkips: [`${FILE}:4: x`, `${FILE}:9: y`]}),
            scopeWith(
              {platformSkips: ['tools/met.test.ts:3: z']},
              'tools/met.test.ts',
            ),
            scopeWith(
              {platformSkips: ['tools/new.test.ts:7: w']},
              'tools/new.test.ts',
            ),
          ],
          expectedWith({}),
          listed,
          {},
        ),
        [
          `${FILE}:4: x; a row skips on Windows through tools/platform-scope.ts alone (this file is listed with 1)`,
          `${FILE}:9: y; a row skips on Windows through tools/platform-scope.ts alone (this file is listed with 1)`,
          'tools/gone.test.ts: listed with 2 skips on Windows, and holds 0',
          'tools/new.test.ts:7: w; a row skips on Windows through tools/platform-scope.ts alone (this file is listed with 0)',
        ],
      );
    });

    it('#4120 (c): a file whose host-script or path count differs from the scope file, one the scope file lacks and one it names with no scope are each a problem', () => {
      const branch = {windowsBranch: ['win32 row']};
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({
              hostScriptCalls: 1,
              hostScriptRows: 3,
              runnerImported: true,
              rowTitles: [{title: 'win32 row', onWindows: true}],
            }),
            scopeWith(
              {hostScriptCalls: 1, hostScriptRows: 1, runnerImported: true},
              'packages/a/test/unit/new.test.ts',
            ),
            scopeWith(
              {hostScriptCalls: 1, hostScriptRows: 5, runnerImported: true},
              'packages/a/test/unit/same.test.ts',
            ),
            scopeWith(
              {posixPathCalls: 1, posixPathRows: 2},
              'tools/paths.test.ts',
            ),
            scopeWith(
              {posixPathCalls: 1, posixPathRows: 1},
              'tools/new.test.ts',
            ),
          ],
          expectedWith({
            rows: {
              [FILE]: 2,
              'packages/a/test/unit/gone.test.ts': 4,
              'packages/a/test/unit/same.test.ts': 5,
            },
            posixClientPaths: {
              'tools/paths.test.ts': {...branch, rows: 3},
              'tools/gone.test.ts': {...branch, rows: 1},
            },
          }),
          [],
          {},
        ),
        [
          `packages/a/test/unit/gone.test.ts: 0 host-script rows, and ${SCOPE_FILE} says 4`,
          `packages/a/test/unit/new.test.ts: 1 host-script rows, and ${SCOPE_FILE} says 0`,
          `${FILE}: 3 host-script rows, and ${SCOPE_FILE} says 2`,
          `tools/gone.test.ts: 0 POSIX client path rows, and ${SCOPE_FILE} says 1`,
          `tools/new.test.ts: 1 POSIX client path rows, and ${SCOPE_FILE} says 0`,
          `tools/paths.test.ts: 2 POSIX client path rows, and ${SCOPE_FILE} says 3`,
        ],
      );
    });

    it('#4120 (c): a Windows branch row must exist in any file and run on a Windows client', () => {
      deepStrictEqual(
        problemsOf(
          [
            scopeWith(
              {posixPathCalls: 1, posixPathRows: 1},
              'tools/paths.test.ts',
            ),
            scopeWith({
              rowTitles: [
                {title: 'pipe on win32', onWindows: true},
                {title: 'run folder on win32', onWindows: false},
                {title: 'twice', onWindows: false},
                {title: 'twice', onWindows: true},
              ],
            }),
          ],
          expectedWith({
            posixClientPaths: {
              'tools/paths.test.ts': {
                rows: 1,
                windowsBranch: [
                  'pipe on win32',
                  'run folder on win32',
                  'twice',
                  'missing',
                ],
              },
            },
          }),
          [],
          {},
        ),
        [
          'tools/paths.test.ts: no row "missing" shows the Windows branch',
          'tools/paths.test.ts: the row "run folder on win32" shows the Windows branch, and a Windows client skips it',
        ],
      );
    });

    it('#4120 (c): a Linux runner job must exist, run on Linux runners alone and run the tool, and no job elsewhere may run the tool off Linux runners', () => {
      const workflows = {
        '.github/workflows/ci.yml': {
          display: jobOn('ubuntu-24.04', ['tools/start-display']),
          pool: jobOn("${{ vars.POOL || 'ubuntu-24.04' }}", [
            'tools/install-podman',
          ]),
          macos: jobOn('macos-15', ['tools/macs']),
          other: jobOn('ubuntu-24.04', ['echo']),
        },
        '.github/workflows/platform.yml': {
          windows: jobOn('windows-2025', ['tools/install-podman']),
        },
      };
      /** A POSIX path entry of one row whose evidence is the job `jobName`. */
      function entryOf(jobName: string): {
        rows: number;
        linuxRunnerJob: string;
      } {
        return {rows: 1, linuxRunnerJob: jobName};
      }
      const files = [
        'tools/start-display.test.ts',
        'tools/install-podman.test.ts',
        'tools/apt-fetch.test.ts',
        'tools/odd.test.ts',
        'tools/macs.test.ts',
      ];
      deepStrictEqual(
        problemsOf(
          files.map(file =>
            scopeWith({posixPathCalls: 1, posixPathRows: 1}, file),
          ),
          expectedWith({
            posixClientPaths: {
              'tools/start-display.test.ts': entryOf(
                '.github/workflows/ci.yml#display',
              ),
              'tools/install-podman.test.ts': entryOf(
                '.github/workflows/ci.yml#pool',
              ),
              'tools/apt-fetch.test.ts': entryOf(
                '.github/workflows/ci.yml#other',
              ),
              'tools/odd.test.ts': entryOf('.github/workflows/ci.yml'),
              'tools/macs.test.ts': entryOf('.github/workflows/ci.yml#macos'),
            },
          }),
          [],
          workflows,
        ),
        [
          'tools/apt-fetch.test.ts: the job .github/workflows/ci.yml#other does not run tools/apt-fetch on Linux runners alone',
          'tools/install-podman.test.ts: tools/install-podman also runs in .github/workflows/platform.yml#windows, which is not on Linux runners alone',
          'tools/macs.test.ts: the job .github/workflows/ci.yml#macos does not run tools/macs on Linux runners alone',
          'tools/macs.test.ts: tools/macs also runs in .github/workflows/ci.yml#macos, which is not on Linux runners alone',
          'tools/odd.test.ts: no job .github/workflows/ci.yml',
        ],
      );
    });

    it('#4120: every listed skip names its issue and a count of one or more', () => {
      deepStrictEqual(
        LISTED_SKIPS.filter(
          entry => !/^#\d+$/.test(entry.issue) || entry.count < 1,
        ),
        [],
      );
    });
  });

  it('#4120: the repository is in scope, and the check says how many rows are scoped', function () {
    this.timeout(60_000);
    const checked = spawnSync(
      process.execPath,
      [path.join(REPOSITORY_ROOT, 'tools', 'check-host-script-scope.ts')],
      {encoding: 'utf8'},
    );
    deepStrictEqual(
      [
        checked.status,
        checked.stderr,
        /^host-script scope: \d+ host-script rows in \d+ files, \d+ POSIX client path rows in \d+ files, \d+ played Windows host rows in \d+ files, \d+ Windows client rows in \d+ files\n$/.test(
          checked.stdout,
        ),
      ],
      [0, '', true],
    );
  });

  describe('the files, the workflows and the scope file', () => {
    let root = '';

    beforeEach(() => {
      root = mkdtempSync(path.join(tmpdir(), 'host-script-scope-'));
    });

    afterEach(() => {
      rmSync(root, {recursive: true, force: true});
    });

    /** Writes `text` at the repository path `file` under the root. */
    function write(file: string, text: string): void {
      mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
      writeFileSync(path.join(root, file), text);
    }

    it('#4120: the files are every module under a package’s test/unit and the tools’ rows, never an installed package', () => {
      write('packages/a/test/unit/x.test.ts', '');
      write('packages/a/test/unit/helpers/fake.ts', '');
      write('packages/a/test/unit/node_modules/m/index.ts', '');
      write('packages/a/test/unit/golden/step.sh', '');
      write('packages/a/src/y.ts', '');
      write('packages/b/src/z.ts', '');
      write('tools/t.test.ts', '');
      write('tools/t.ts', '');
      write('tools/plugins/p.test.ts', '');
      deepStrictEqual(unitTestFiles(root), [
        'packages/a/test/unit/helpers/fake.ts',
        'packages/a/test/unit/x.test.ts',
        'tools/plugins/p.test.ts',
        'tools/t.test.ts',
      ]);
    });

    it('#4120 (c): a workflow’s jobs are read with where each runs and what its steps run, and a repository with no workflows has none', () => {
      const none = workflowsUnder(root);
      write(
        '.github/workflows/ci.yml',
        `jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - run: tools/start-display
      - 3
  reused:
    uses: ./.github/workflows/other.yml
  oddity: 3
`,
      );
      write('.github/workflows/README.md', 'not a workflow');
      write('.github/workflows/empty.yaml', 'name: empty\n');
      deepStrictEqual(
        [none, workflowsUnder(root), jobsOf('[]'), jobsOf('jobs: [1]')],
        [
          {},
          {
            '.github/workflows/ci.yml': {
              build: {runsOn: '"ubuntu-24.04"', runs: ['tools/start-display']},
              reused: {runsOn: '""', runs: []},
              oddity: {runsOn: '""', runs: []},
            },
            '.github/workflows/empty.yaml': {},
          },
          {},
          {},
        ],
      );
    });

    it('#4120 (c), #5763: the scope file holds a "rows" object of counts, a "posixClientPaths" object of entries, each a count of one or more with one kind of evidence, a "playedWindowsHosts" object of counts and a "windowsClientRuns" object of counts, and anything else is refused', () => {
      /** What the scope file `text` reads as, or the message it is refused with. */
      function readOf(text: string): unknown {
        try {
          return expectedScopeOf(text);
        } catch (caught) {
          return (caught as Error).message;
        }
      }
      const refused = `${SCOPE_FILE} holds no "rows" object of counts, "posixClientPaths" object of entries, each a count of one or more with one kind of evidence, "playedWindowsHosts" object of counts and "windowsClientRuns" object of counts`;
      const good =
        '{"rows": {"a.test.ts": 3}, "posixClientPaths": {"b.test.ts": {"rows": 2, "windowsBranch": ["x"]}, "c.test.ts": {"rows": 1, "linuxRunnerJob": "ci.yml#job"}}, "playedWindowsHosts": {"d.test.ts": 4}, "windowsClientRuns": {"e.test.ts": 3}}';
      /** A scope file whose one POSIX path entry is `entry`. */
      function withPath(entry: string): string {
        return `{"rows": {}, "posixClientPaths": {"b.test.ts": ${entry}}, "playedWindowsHosts": {}, "windowsClientRuns": {}}`;
      }
      deepStrictEqual(
        [
          good,
          'null',
          '[]',
          '{"rows": {}}',
          '{"rows": {}, "posixClientPaths": {}}',
          '{"rows": {}, "posixClientPaths": {}, "playedWindowsHosts": {}}',
          '{"rows": {}, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {"e.test.ts": 0}}',
          '{"rows": null, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {}}',
          '{"rows": {"a.test.ts": 1.5}, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {}}',
          '{"rows": {"a.test.ts": 0}, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {}}',
          '{"rows": {}, "posixClientPaths": {}, "playedWindowsHosts": {"d.test.ts": 0}, "windowsClientRuns": {}}',
          withPath('3'),
          withPath('{"rows": 1.5, "windowsBranch": ["x"]}'),
          withPath('{"rows": 0, "windowsBranch": ["x"]}'),
          withPath('{"rows": 1}'),
          withPath('{"rows": 1, "windowsBranch": []}'),
          withPath('{"rows": 1, "windowsBranch": [2]}'),
          withPath('{"rows": 1, "linuxRunnerJob": "ci.yml"}'),
          withPath(
            '{"rows": 1, "windowsBranch": ["x"], "linuxRunnerJob": "ci.yml#job"}',
          ),
          withPath('{"rows": 1, "windowsBranch": "x"}'),
          withPath('{"rows": 1, "other": "x"}'),
        ].map(readOf),
        [
          {
            rows: {'a.test.ts': 3},
            posixClientPaths: {
              'b.test.ts': {rows: 2, windowsBranch: ['x']},
              'c.test.ts': {rows: 1, linuxRunnerJob: 'ci.yml#job'},
            },
            playedWindowsHosts: {'d.test.ts': 4},
            windowsClientRuns: {'e.test.ts': 3},
          },
          ...Array<string>(20).fill(refused),
        ],
      );
    });

    it('#4120: a repository in scope prints the totals and exits 0; one out of scope prints each problem and exits 1; an unreadable scope file is one problem', () => {
      const lines: string[] = [];
      const output = {
        problem: (line: string) => lines.push(`problem ${line}`),
        summary: (line: string) => lines.push(`summary ${line}`),
      };
      mkdirSync(path.join(root, 'packages'));
      write(
        'packages/a/test/unit/x.test.ts',
        "import {localChannel} from 'lib-host';\ndescribeHostScriptRuns('s', () => {\n  it('a', () => {});\n});\n",
      );
      write(
        SCOPE_FILE,
        '{"rows": {"packages/a/test/unit/x.test.ts": 1}, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {}}',
      );
      const inScope = reportScope(root, output, []);
      write(
        SCOPE_FILE,
        '{"rows": {}, "posixClientPaths": {}, "playedWindowsHosts": {}, "windowsClientRuns": {}}',
      );
      const outOfScope = reportScope(root, output, []);
      write(SCOPE_FILE, '{');
      const unreadable = reportScope(root, output, []);
      deepStrictEqual(
        [
          inScope,
          outOfScope,
          unreadable,
          lines.slice(0, 3),
          lines[3]?.startsWith('problem check-host-script-scope: '),
          lines.length,
        ],
        [
          0,
          1,
          1,
          [
            'summary host-script scope: 1 host-script rows in 1 files, 0 POSIX client path rows in 0 files, 0 played Windows host rows in 0 files, 0 Windows client rows in 0 files',
            `problem packages/a/test/unit/x.test.ts: 1 host-script rows, and ${SCOPE_FILE} says 0`,
            'summary host-script scope: 0 host-script rows in 0 files, 0 POSIX client path rows in 0 files, 0 played Windows host rows in 0 files, 0 Windows client rows in 0 files',
          ],
          true,
          4,
        ],
      );
    });
  });
});
