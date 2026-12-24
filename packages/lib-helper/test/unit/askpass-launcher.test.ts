import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  chmodSync,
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
  installLauncher,
  launcherText,
  type LauncherFiles,
  nodeLauncherFiles,
} from '../../src/index.ts';
import {launcherRunOf} from '../../../../tools/platform-scope.ts';

const PROGRAM = path.join(
  import.meta.dirname,
  '..',
  'fixtures',
  'print-arguments.ts',
);

describe('askpass launcher', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'launcher-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('runs the program on the editor runtime as Node.js and passes the arguments on', () => {
    deepStrictEqual(
      launcherText('/Apps/Code Helper', "/x/it's askpass.js"),
      [
        '#!/bin/sh',
        `ELECTRON_RUN_AS_NODE=1 exec '/Apps/Code Helper' '/x/it'\\''s askpass.js' "$@"`,
        '',
      ].join('\n'),
    );
  });

  it('names the file by its text and writes it through the port', async () => {
    const written: Array<[string, string]> = [];
    const files: LauncherFiles = {
      writeExecutable: (file, text) => {
        written.push([file, text]);
        return Promise.resolve();
      },
    };
    const first = await installLauncher(files, '/run', '/bin/node', '/a.js');
    const second = await installLauncher(files, '/run', '/bin/node', '/b.js');
    deepStrictEqual(
      [
        written.map(([, text]) => text),
        first === second,
        path.dirname(first) === path.join('/run', 'rh-askpass'),
        /^rh-askpass-[0-9a-f]{16}$/.test(path.basename(first)),
      ],
      [
        [
          launcherText('/bin/node', '/a.js'),
          launcherText('/bin/node', '/b.js'),
        ],
        false,
        true,
        true,
      ],
    );
  });

  // The launcher's folder inherits the access list of %TEMP% on Windows and the product sets none there (ADR-0013's
  // process-start line, as amended by #6016), so the four rows on modes run where a client keeps them.
  (process.platform === 'win32' ? it.skip : it)(
    'writes a file only the user can read, write or run, also over an older one',
    async () => {
      const file = path.join(folder, 'run', 'askpass.sh');
      await nodeLauncherFiles.writeExecutable(file, 'one');
      await nodeLauncherFiles.writeExecutable(file, 'two');
      deepStrictEqual(
        [readFileSync(file, 'utf8'), statSync(file).mode & 0o777],
        ['two', 0o700],
      );
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'resets the mode of a file that was loosened',
    async () => {
      const file = path.join(folder, 'askpass.sh');
      writeFileSync(file, 'one');
      chmodSync(file, 0o644);
      await nodeLauncherFiles.writeExecutable(file, 'two');
      deepStrictEqual(statSync(file).mode & 0o777, 0o700);
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'creates the folder so that only the user can enter it',
    async () => {
      const file = path.join(folder, 'new', 'askpass.sh');
      await nodeLauncherFiles.writeExecutable(file, 'one');
      deepStrictEqual(statSync(path.dirname(file)).mode & 0o777, 0o700);
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'sets the mode of a folder that exists and is open to others',
    async () => {
      const open = path.join(folder, 'open');
      mkdirSync(open, {mode: 0o755});
      chmodSync(open, 0o755);
      await nodeLauncherFiles.writeExecutable(
        path.join(open, 'askpass.sh'),
        'x',
      );
      deepStrictEqual(statSync(open).mode & 0o777, 0o700);
    },
  );

  it('starts the program from a path with a space and hands it the question', async () => {
    const launcher = await installLauncher(
      nodeLauncherFiles,
      path.join(folder, 'with space'),
      process.execPath,
      PROGRAM,
    );
    const run = launcherRunOf(launcher);
    deepStrictEqual(
      execFileSync(run.program, [...run.words, "it's a question: "], {
        encoding: 'utf8',
      }),
      JSON.stringify(["it's a question: "]),
    );
  });
});
