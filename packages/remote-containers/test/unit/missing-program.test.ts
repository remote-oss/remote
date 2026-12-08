import {deepStrictEqual} from 'node:assert';
import {
  missingProgramDetail,
  notOnPathDetail,
  pathOf,
} from '../../src/engine/missing-program.ts';

const WINDOWS_PATH = 'C:\\Docker\\bin;C:\\Windows';

describe('the detail of a program that is missing (card #4114)', () => {
  it('F-0905 AC-28: on Windows a bare name the PATH lacks gives the sentence with the PATH', () => {
    deepStrictEqual(
      missingProgramDetail('spawn docker ENOENT', 'docker', 'win32', {
        Path: WINDOWS_PATH,
      }),
      `Exectuable 'docker' not found on PATH '${WINDOWS_PATH}'.`,
    );
  });

  it('F-0905 AC-28: on Windows a path that does not exist gives the system error', () => {
    deepStrictEqual(
      missingProgramDetail(
        'spawn C:\\x\\docker.exe ENOENT',
        'C:\\x\\docker.exe',
        'win32',
        {Path: WINDOWS_PATH},
      ),
      'A system error occurred (spawn C:\\x\\docker.exe ENOENT)',
    );
  });

  it('F-0905 7.E2: on Linux and macOS a missing program, bare or a path, gives the system error', () => {
    deepStrictEqual(
      [
        missingProgramDetail('spawn docker ENOENT', 'docker', 'linux', {}),
        missingProgramDetail(
          'spawn /opt/docker ENOENT',
          '/opt/docker',
          'darwin',
          {},
        ),
      ],
      [
        'A system error occurred (spawn docker ENOENT)',
        'A system error occurred (spawn /opt/docker ENOENT)',
      ],
    );
  });

  it('a failure that is not a missing program keeps its detail on every platform', () => {
    deepStrictEqual(
      ['win32', 'linux'].map(platform =>
        missingProgramDetail('spawn docker EACCES', 'docker', platform, {}),
      ),
      ['spawn docker EACCES', 'spawn docker EACCES'],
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
