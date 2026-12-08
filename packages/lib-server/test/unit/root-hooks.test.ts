import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPOSITORY = path.resolve(HERE, '../../../..');
const HOOKS = path.join(HERE, 'root-hooks.ts');

describe('the root hooks of the unit tests (card #3851)', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'root-hooks-'));
  });

  afterEach(() => {
    rmSync(workspace, {recursive: true, force: true});
  });

  /** The `fake-host-*` folders left in a private temporary folder after mocha ran four files in two parallel workers. */
  function leftAfterParallelRun(hooks: readonly string[]): string[] {
    const temporary = path.join(workspace, 'tmp');
    mkdirSync(temporary);
    const files = [1, 2, 3, 4].map(number => {
      const file = path.join(workspace, `host-${String(number)}.test.ts`);
      writeFileSync(
        file,
        `import {fakeHost} from ${JSON.stringify(pathToFileURL(path.join(HERE, 'fake-host.ts')).href)};\nit('makes a fake host', () => {\n  fakeHost();\n});\n`,
      );
      return file;
    });
    const mocha = createRequire(import.meta.url).resolve('mocha/bin/mocha.js');
    const result = spawnSync(
      process.execPath,
      [
        mocha,
        '--no-config',
        '--extension=ts',
        ...hooks.flatMap(file => ['--require', file]),
        '--parallel',
        '--jobs=2',
        ...files,
      ],
      {
        cwd: REPOSITORY,
        env: {
          ...process.env,
          ...Object.fromEntries(
            ['TMPDIR', 'TEMP', 'TMP'].map(name => [name, temporary]),
          ),
        },
        encoding: 'utf8',
      },
    );
    deepStrictEqual(result.status, 0, result.stdout + result.stderr);
    return readdirSync(temporary).filter(name => name.startsWith('fake-host-'));
  }

  it('#3851: four files in two parallel workers leave no fake host folder when the root hooks are loaded', function () {
    this.timeout(60_000);
    deepStrictEqual(leftAfterParallelRun([HOOKS]), []);
  });

  it('#3851: the same four files do leave fake host folders without the root hooks, so the row above can fail', function () {
    this.timeout(60_000);
    deepStrictEqual(leftAfterParallelRun([]).length, 4);
  });

  it('#3851: .mocharc.json and the package’s coverage.json both name the root hooks, so the unit tests and the coverage run load them', () => {
    const mocharc = JSON.parse(
      readFileSync(path.join(REPOSITORY, '.mocharc.json'), 'utf8'),
    ) as {require?: string[]};
    const coverage = JSON.parse(
      readFileSync(path.join(HERE, '../../coverage.json'), 'utf8'),
    ) as {require?: string[]};
    deepStrictEqual(
      [
        mocharc.require?.map(file => path.resolve(REPOSITORY, file)),
        coverage.require?.map(file => path.resolve(HERE, '../..', file)),
      ],
      [[HOOKS], [HOOKS]],
    );
  });
});
