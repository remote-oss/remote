import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  expectedRowsOf,
  type FileScope,
  HELPER_ROWS,
  LISTED_SKIPS,
  problemsOf,
  reportScope,
  SCOPE_FILE,
  scopeOf,
  unitTestFiles,
} from './check-host-script-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';

const FILE = 'packages/lib-server/test/unit/sample.test.ts';

const RUNNER_IMPORT = "import {runScript} from './fake-host.ts';\n";

/** A scope of `file` with the fields `fields` changes. */
function scopeWith(fields: Partial<FileScope>, file = FILE): FileScope {
  return {
    file,
    helperCalls: 0,
    scopedRows: 0,
    runnerImported: false,
    platformSkips: [],
    ...fields,
  };
}

describe('check-host-script-scope (card #4121)', () => {
  describe('what a file holds', () => {
    it('#4120: the rows of every use of the helper are counted, nested suites and specify and test rows too', () => {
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
});
`;
      const scope = scopeOf(FILE, text);
      deepStrictEqual(
        [scope.helperCalls, scope.scopedRows, scope.runnerImported],
        [2, 4, true],
      );
    });

    it('#4120 (a): a runner is a named import of a listed module, read relative to the file or by its package, under any local name', () => {
      deepStrictEqual(
        [
          "import {runScript} from './fake-host.ts';",
          "import {runScript as run} from './fake-host.ts';",
          "import {localChannel} from 'lib-host';",
          "import {spawn} from 'node:child_process';",
          "import {runScript} from './other-host.ts';",
          "import {blockOf} from './fake-host.ts';",
          "import * as host from './fake-host.ts';",
          "import fakeHost from './fake-host.ts';",
          "import './fake-host.ts';",
        ].map(line => scopeOf(FILE, line).runnerImported),
        [true, true, true, true, false, false, false, false, false],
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
        `${FILE}:5: a skip under a platform test: this.skip`,
        `${FILE}:10: a skip under a platform test: this.skip`,
        `${FILE}:13: a skip under a platform test: it.skip`,
        `${FILE}:15: a skip under a platform test: xit`,
        `${FILE}:18: a skip under a platform test: describe.skip`,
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
    it('#4120 (a): a file that uses the helper and imports no runner is a problem, and the helper’s own rows are not', () => {
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({helperCalls: 1, scopedRows: 2}),
            scopeWith({helperCalls: 3, scopedRows: 0}, HELPER_ROWS),
          ],
          {[FILE]: 2},
          [],
        ),
        [
          `${FILE}: uses describeHostScriptRuns but imports no shell runner (runScript, shellChannel, localChannel, localProcesses, localExecServer, localExecServer, nodeProcessSpawner, execFile, execFileSync, spawn)`,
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
          {},
          listed,
        ),
        [
          `${FILE}:4: x; a row skips on Windows through describeHostScriptRuns alone (this file is listed with 1)`,
          `${FILE}:9: y; a row skips on Windows through describeHostScriptRuns alone (this file is listed with 1)`,
          'tools/gone.test.ts: listed with 2 skips on Windows, and holds 0',
          'tools/new.test.ts:7: w; a row skips on Windows through describeHostScriptRuns alone (this file is listed with 0)',
        ],
      );
    });

    it('#4120 (c): a scoped file whose count differs from the scope file, one the scope file lacks and one it names that has no scope are each a problem', () => {
      deepStrictEqual(
        problemsOf(
          [
            scopeWith({helperCalls: 1, scopedRows: 3, runnerImported: true}),
            scopeWith(
              {helperCalls: 1, scopedRows: 1, runnerImported: true},
              'packages/a/test/unit/new.test.ts',
            ),
            scopeWith(
              {helperCalls: 1, scopedRows: 5, runnerImported: true},
              'packages/a/test/unit/same.test.ts',
            ),
          ],
          {
            [FILE]: 2,
            'packages/a/test/unit/gone.test.ts': 4,
            'packages/a/test/unit/same.test.ts': 5,
          },
          [],
        ),
        [
          `packages/a/test/unit/gone.test.ts: 0 scoped rows, and ${SCOPE_FILE} says 4`,
          `packages/a/test/unit/new.test.ts: 1 scoped rows, and ${SCOPE_FILE} says 0`,
          `${FILE}: 3 scoped rows, and ${SCOPE_FILE} says 2`,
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

  it('#4120: the repository is in scope, and the check says how many rows are scoped', () => {
    const checked = spawnSync(
      process.execPath,
      [path.join(REPOSITORY_ROOT, 'tools', 'check-host-script-scope.ts')],
      {encoding: 'utf8'},
    );
    deepStrictEqual(
      [
        checked.status,
        checked.stderr,
        /^host-script scope: \d+ scoped rows in \d+ files\n$/.test(
          checked.stdout,
        ),
      ],
      [0, '', true],
    );
  });

  describe('the files and the scope file', () => {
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

    it('#4120 (c): the scope file is an object of counts under "rows", and anything else is refused', () => {
      /** What the scope file `text` reads as, or the message it is refused with. */
      function readOf(text: string): unknown {
        try {
          return expectedRowsOf(text);
        } catch (caught) {
          return (caught as Error).message;
        }
      }
      const refused = `${SCOPE_FILE} holds no "rows" object of counts`;
      deepStrictEqual(
        [
          '{"rows": {"a.test.ts": 3}}',
          'null',
          '[]',
          '{}',
          '{"rows": null}',
          '{"rows": {"a.test.ts": 1.5}}',
        ].map(readOf),
        [{'a.test.ts': 3}, refused, refused, refused, refused, refused],
      );
    });

    it('#4120: a repository in scope prints the total and exits 0; one out of scope prints each problem and exits 1; an unreadable scope file is one problem', () => {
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
      write(SCOPE_FILE, '{"rows": {"packages/a/test/unit/x.test.ts": 1}}');
      const inScope = reportScope(root, output, []);
      write(SCOPE_FILE, '{"rows": {}}');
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
            'summary host-script scope: 1 scoped rows in 1 files',
            `problem packages/a/test/unit/x.test.ts: 1 scoped rows, and ${SCOPE_FILE} says 0`,
            'summary host-script scope: 0 scoped rows in 0 files',
          ],
          true,
          4,
        ],
      );
    });
  });
});
