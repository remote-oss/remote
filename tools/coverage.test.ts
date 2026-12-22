import {
  deepStrictEqual,
  notStrictEqual,
  strictEqual,
  throws,
} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  type CoverageNumbers,
  type CoverageUnit,
  coverageUnits,
  exclusionProblems,
  gateProblems,
  hasRuntimeCode,
  measureUnit,
  nextRatchet,
  runCoverage,
  shardArgument,
  shardOf,
  typesOnlyFiles,
} from './coverage.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

const passing: CoverageNumbers = {lines: 95, branches: 90, functions: 100};

describe('coverage', () => {
  let workspace: TemporaryWorkspace;

  function unitAt(position: number): CoverageUnit {
    const unit = coverageUnits(workspace.root)[position];
    if (unit === undefined) {
      throw new Error(`the workspace has no unit at ${String(position)}`);
    }
    return unit;
  }

  function packageUnit(): CoverageUnit {
    return unitAt(1);
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('coverage');
    workspace.writeManifest('remote-a');
    workspace.writeManifest('remote-b');
    workspace.write('tools/.keep', '');
    workspace.write('packages/remote-a/MAINTAINERS.md', '# remote-a\n');
    workspace.write(
      'packages/remote-a/src/sign.ts',
      "export function sign(value: number): string {\n  if (value < 0) {\n    return 'negative';\n  }\n  return 'positive';\n}\n",
    );
    workspace.write(
      'packages/remote-a/test/unit/sign.test.ts',
      "import {strictEqual} from 'node:assert';\nimport {sign} from '../../src/sign.ts';\n\nit('signs a negative number', () => {\n  strictEqual(sign(-1), 'negative');\n});\n",
    );
  });

  afterEach(() => {
    workspace.remove();
  });

  describe('units', () => {
    it('measure the unit and integration tests of a package', () => {
      workspace.write('packages/remote-a/test/integration/.keep', '');
      deepStrictEqual(packageUnit().tests, [
        'packages/remote-a/test/unit/**/*.test.ts',
        'packages/remote-a/test/integration/**/*.test.ts',
      ]);
    });

    it('are tools/ and each package with src/', () => {
      deepStrictEqual(
        coverageUnits(workspace.root).map(unit => unit.name),
        ['tools', 'remote-a'],
      );
    });
  });

  describe('exclusions', () => {
    it('accept a listed file with a reason', () => {
      workspace.write('packages/remote-a/src/editor.ts', '');
      workspace.write(
        'packages/remote-a/MAINTAINERS.md',
        'Excluded: src/editor.ts\n',
      );
      deepStrictEqual(
        exclusionProblems(
          packageUnit(),
          {exclude: {'src/editor.ts': 'only the editor calls it'}},
          [],
        ),
        [],
      );
    });

    it('report a missing reason, a stale file and a missing MAINTAINERS.md entry', () => {
      deepStrictEqual(
        exclusionProblems(packageUnit(), {exclude: {'src/gone.ts': ' '}}, []),
        [
          'remote-a: exclusion src/gone.ts has no reason',
          'remote-a: exclusion src/gone.ts names no file',
          'remote-a: exclusion src/gone.ts is not listed in MAINTAINERS.md',
        ],
      );
    });

    it('read the list from README.md in a package that has no MAINTAINERS.md, and from MAINTAINERS.md in one that has', () => {
      workspace.write('packages/remote-b/README.md', 'src/editor.ts\n');
      workspace.write('packages/remote-b/src/editor.ts', '');
      workspace.write('packages/remote-a/src/editor.ts', '');
      deepStrictEqual(
        [
          exclusionProblems(
            unitAt(2),
            {exclude: {'src/editor.ts': 'only the editor calls it'}},
            [],
          ),
          exclusionProblems(
            packageUnit(),
            {exclude: {'src/editor.ts': 'only the editor calls it'}},
            [],
          ),
        ],
        [
          [],
          ['remote-a: exclusion src/editor.ts is not listed in MAINTAINERS.md'],
        ],
      );
    });

    it('need no MAINTAINERS.md entry for tools/', () => {
      workspace.write('tools/run.ts', '');
      deepStrictEqual(
        exclusionProblems(unitAt(0), {exclude: {'run.ts': 'a script'}}, []),
        [],
      );
    });

    it('report a named generated file as covered by the rule', () => {
      workspace.write('packages/remote-a/src/x.generated.ts', '');
      deepStrictEqual(
        exclusionProblems(
          packageUnit(),
          {exclude: {'src/x.generated.ts': 'generated'}},
          [],
        ),
        [
          'remote-a: exclusion src/x.generated.ts is covered by the generated-file rule; remove the entry',
        ],
      );
    });

    it('tooling-102: report a named file without runtime code as covered by the types-only rule, and nothing else about it', () => {
      workspace.write(
        'packages/remote-a/src/shapes.ts',
        'export interface Shape {\n  sides: number;\n}\n',
      );
      deepStrictEqual(
        exclusionProblems(
          packageUnit(),
          {exclude: {'src/shapes.ts': 'types only; no executable code'}},
          typesOnlyFiles(packageUnit(), workspace.root),
        ),
        [
          'remote-a: exclusion src/shapes.ts is covered by the types-only rule; remove the entry',
        ],
      );
    });
  });

  describe('files without runtime code', () => {
    it('tooling-102: a file of interfaces, types and type-only imports and exports has none', () => {
      deepStrictEqual(
        hasRuntimeCode(
          "import type {Other} from './other.ts';\nimport {type Third} from './third.ts';\n// a comment\nexport interface Shape {\n  other: Other;\n  third: Third;\n}\nexport type Name = string;\nexport type {Other};\n",
        ),
        false,
      );
    });

    it('tooling-102: a file with one constant or one function has some', () => {
      deepStrictEqual(
        [
          hasRuntimeCode('export const x = 1;\n'),
          hasRuntimeCode('export function f(): void {}\n'),
        ],
        [true, true],
      );
    });

    it('tooling-102: the unit’s types-only files are listed, relative to the unit and sorted, and not a test, a generated file or a fixture', () => {
      workspace.write(
        'packages/remote-a/src/shapes.ts',
        'export interface Shape {\n  sides: number;\n}\n',
      );
      workspace.write(
        'packages/remote-a/src/deep/kinds.ts',
        'export type Kind = string;\n',
      );
      workspace.write(
        'packages/remote-a/src/x.generated.ts',
        'export type Generated = string;\n',
      );
      workspace.write(
        'packages/remote-a/src/fixtures/shape.ts',
        'export type Fixture = string;\n',
      );
      workspace.write(
        'packages/remote-a/src/shape.test.ts',
        'export type Tested = string;\n',
      );
      workspace.write(
        'packages/remote-a/src/node_modules/dependency/types.ts',
        'export type Installed = string;\n',
      );
      deepStrictEqual(typesOnlyFiles(packageUnit(), workspace.root), [
        'src/deep/kinds.ts',
        'src/shapes.ts',
      ]);
    });

    it('tooling-102: a unit without a source folder has none', () => {
      deepStrictEqual(
        typesOnlyFiles(
          {...packageUnit(), sources: 'packages/gone/src/**/*.ts'},
          workspace.root,
        ),
        [],
      );
    });
  });

  describe('gates', () => {
    it('pass numbers at the gates', () => {
      deepStrictEqual(
        gateProblems(
          'unit',
          {lines: 90, branches: 85, functions: 90},
          undefined,
        ),
        [],
      );
    });

    it('report each number below its gate', () => {
      deepStrictEqual(
        gateProblems(
          'unit',
          {lines: 89.9, branches: 84, functions: 50},
          undefined,
        ),
        [
          'unit: lines 89.9 % is below the gate of 90 %',
          'unit: branches 84 % is below the gate of 85 %',
          'unit: functions 50 % is below the gate of 90 %',
        ],
      );
    });

    it('allow a drop of half a point below the record', () => {
      deepStrictEqual(
        gateProblems('unit', {...passing, lines: 94.5}, passing),
        [],
      );
    });

    it('report a drop of more than half a point below the record', () => {
      deepStrictEqual(
        gateProblems('unit', {...passing, branches: 89.4}, passing),
        [
          'unit: branches 89.4 % dropped more than 0.5 points below the record of 90 %',
        ],
      );
    });
  });

  describe('ratchet', () => {
    it('keeps the larger of record and measurement', () => {
      deepStrictEqual(
        nextRatchet(passing, {lines: 99, branches: 89.8, functions: 100}),
        {lines: 99, branches: 90, functions: 100},
      );
    });

    it('starts from the measurement', () => {
      deepStrictEqual(nextRatchet(undefined, passing), passing);
    });
  });

  describe('measurement', () => {
    it('measures a package with c8', function () {
      this.timeout(30_000);
      deepStrictEqual(measureUnit(workspace.root, packageUnit(), []), {
        lines: 83.33,
        branches: 66.66,
        functions: 100,
      });
    });

    it('does not count a generated file, even when uncovered', function () {
      this.timeout(30_000);
      workspace.write(
        'packages/remote-a/src/x.generated.ts',
        'export function neverRun(): string {\n  return "generated";\n}\n',
      );
      deepStrictEqual(measureUnit(workspace.root, packageUnit(), []), {
        lines: 83.33,
        branches: 66.66,
        functions: 100,
      });
    });

    it('still counts an uncovered file that is not generated', function () {
      this.timeout(30_000);
      workspace.write(
        'packages/remote-a/src/plain.ts',
        'export const one = 1;\nexport function a() {\n  return 1;\n}\nexport function b() {\n  return 2;\n}\n',
      );
      deepStrictEqual(measureUnit(workspace.root, packageUnit(), []), {
        lines: 38.46,
        branches: 50,
        functions: 50,
      });
    });

    it('loads the files its coverage.json requires, so a root hook runs in every worker', function () {
      this.timeout(30_000);
      workspace.write(
        'packages/remote-a/coverage.json',
        '{"require": ["test/unit/hooks.ts"]}\n',
      );
      workspace.write(
        'packages/remote-a/test/unit/hooks.ts',
        'export const mochaHooks = {\n  beforeAll() {\n    process.env.UNIT_HOOK_LOADED = "yes";\n  },\n};\n',
      );
      workspace.write(
        'packages/remote-a/test/unit/hooked.test.ts',
        "import {strictEqual} from 'node:assert';\n\nit('runs after the required root hook', () => {\n  strictEqual(process.env.UNIT_HOOK_LOADED, 'yes');\n});\n",
      );
      deepStrictEqual(measureUnit(workspace.root, packageUnit(), []), {
        lines: 83.33,
        branches: 66.66,
        functions: 100,
      });
    });

    it('returns nothing when the tests fail', function () {
      this.timeout(30_000);
      workspace.write(
        'packages/remote-a/test/unit/sign.test.ts',
        "import {strictEqual} from 'node:assert';\n\nit('fails', () => {\n  strictEqual(1, 2);\n});\n",
      );
      strictEqual(measureUnit(workspace.root, packageUnit(), []), undefined);
    });

    it('tooling-74: test files run in parallel processes give the numbers of a serial run', function () {
      this.timeout(60_000);
      workspace.write(
        'packages/remote-a/test/unit/second.test.ts',
        "import {strictEqual} from 'node:assert';\nimport {sign} from '../../src/sign.ts';\n\nit('signs a positive number', () => {\n  strictEqual(sign(1), 'positive');\n});\n",
      );
      // The second file alone covers the other branch: a parallel run that lost one process's coverage reads below 100.
      const full = {lines: 100, branches: 100, functions: 100};
      deepStrictEqual(
        [
          measureUnit(workspace.root, packageUnit(), [], 2),
          measureUnit(workspace.root, packageUnit(), [], 1),
        ],
        [full, full],
      );
    });

    it('tooling-74: a failing test in a parallel run returns nothing', function () {
      this.timeout(60_000);
      workspace.write(
        'packages/remote-a/test/unit/sign.test.ts',
        "import {strictEqual} from 'node:assert';\n\nit('fails', () => {\n  strictEqual(1, 2);\n});\n",
      );
      strictEqual(measureUnit(workspace.root, packageUnit(), [], 2), undefined);
    });

    it('tooling-21: a unit test of 2.5 s passes under the 10 s default', function () {
      this.timeout(30_000);
      workspace.write(
        'packages/remote-a/test/unit/slow.test.ts',
        "it('waits', async () => {\n  await new Promise(resolve => setTimeout(resolve, 2500));\n});\n",
      );
      notStrictEqual(measureUnit(workspace.root, packageUnit(), []), undefined);
    });
  });

  describe('run', () => {
    function measured(numbers: CoverageNumbers | undefined) {
      return (): CoverageNumbers | undefined => numbers;
    }

    it('reports a unit without a ratchet', () => {
      deepStrictEqual(runCoverage(workspace.root, false, measured(passing)), [
        'tools: coverage.json has no ratchet; run pnpm coverage:update',
        'remote-a: coverage.json has no ratchet; run pnpm coverage:update',
      ]);
    });

    it('tooling-102: the files without runtime code are among the exclusions the measurement is given, after the named ones', () => {
      workspace.write(
        'packages/remote-a/src/shapes.ts',
        'export interface Shape {\n  sides: number;\n}\n',
      );
      workspace.write('packages/remote-a/coverage.json', {
        exclude: {'src/sign.ts': 'a reason'},
        ratchet: passing,
      });
      workspace.write('packages/remote-a/MAINTAINERS.md', 'src/sign.ts\n');
      workspace.write('tools/coverage.json', {ratchet: passing});
      const given: Array<[string, string[]]> = [];
      runCoverage(workspace.root, false, (root, unit, excluded) => {
        given.push([unit.name, excluded]);
        return passing;
      });
      deepStrictEqual(given, [
        ['tools', []],
        ['remote-a', ['src/sign.ts', 'src/shapes.ts']],
      ]);
    });

    it('records the ratchet on update', () => {
      runCoverage(workspace.root, true, measured(passing));
      const file = path.join(workspace.root, 'packages/remote-a/coverage.json');
      deepStrictEqual(JSON.parse(readFileSync(file, 'utf8')), {
        ratchet: passing,
      });
    });

    it('reports failing tests and keeps the record', () => {
      workspace.write('packages/remote-a/coverage.json', {ratchet: passing});
      workspace.write('tools/coverage.json', {ratchet: passing});
      deepStrictEqual(runCoverage(workspace.root, true, measured(undefined)), [
        'tools: the tests failed or none were found',
        'remote-a: the tests failed or none were found',
      ]);
    });

    it('does not update a unit below its gate', () => {
      runCoverage(
        workspace.root,
        true,
        measured({lines: 10, branches: 10, functions: 10}),
      );
      strictEqual(
        existsSync(
          path.join(workspace.root, 'packages/remote-a/coverage.json'),
        ),
        false,
      );
    });
  });

  describe('shards', () => {
    it('hold each unit once between them, every count-th from the index-th', () => {
      const units = ['tools', 'lib-a', 'lib-b', 'remote-a', 'remote-b'];
      deepStrictEqual(
        [1, 2, 3].map(index => shardOf(units, {index, count: 3})),
        [['tools', 'remote-a'], ['lib-a', 'remote-b'], ['lib-b']],
      );
    });

    it('are every unit without the option', () => {
      deepStrictEqual(shardOf(['tools', 'lib-a']), ['tools', 'lib-a']);
    });

    it('come from --shard index/count, and nothing without it', () => {
      deepStrictEqual(
        [
          shardArgument(['node', 'coverage.ts', '--shard', '2/4']),
          shardArgument(['node', 'coverage.ts']),
        ],
        [{index: 2, count: 4}, undefined],
      );
    });

    it('refuse a malformed option', () => {
      for (const value of ['0/4', '5/4', '2/0', 'two', undefined]) {
        throws(
          () =>
            shardArgument(['--shard', ...(value === undefined ? [] : [value])]),
          /--shard takes <index>\/<count>/,
        );
      }
    });
  });
});
