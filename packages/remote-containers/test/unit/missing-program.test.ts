import {deepStrictEqual} from 'node:assert';
import {
  missingProgramDetail,
  notOnPathDetail,
  pathOf,
} from '../../src/engine/missing-program.ts';

const WINDOWS_PATH = 'C:\\Docker\\bin;C:\\Windows';

describe('the detail of a program that is missing (card #4114)', () => {
  it('F-0905 7.E2: a missing program, bare or a path, gives the system error', () => {
    deepStrictEqual(
      [
        missingProgramDetail('spawn docker ENOENT'),
        missingProgramDetail('spawn C:\\x\\docker.exe ENOENT'),
      ],
      [
        'A system error occurred (spawn docker ENOENT)',
        'A system error occurred (spawn C:\\x\\docker.exe ENOENT)',
      ],
    );
  });

  it('a failure that is not a missing program keeps its detail', () => {
    deepStrictEqual(
      missingProgramDetail('spawn docker EACCES'),
      'spawn docker EACCES',
    );
  });

  it('the PATH is found whatever case its name has, and is empty when there is none', () => {
    deepStrictEqual(
      [
        pathOf({PATH: '/usr/bin'}),
        pathOf({Path: WINDOWS_PATH}),
        pathOf({}),
        notOnPathDetail('kubectl', {}),
      ],
      [
        '/usr/bin',
        WINDOWS_PATH,
        '',
        "Exectuable 'kubectl' not found on PATH ''.",
      ],
    );
  });
});
