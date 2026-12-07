import {deepStrictEqual} from 'node:assert';
import {
  movedCwdLine,
  movedCwdOf,
  movedCwdWarning,
  movedSpawn,
  type MovedSpawn,
} from '../../src/programs/spawn-cwd.ts';

const DOTTED = 'C:\\w\\f412end.';

/** The spawn of `command` with `programArguments` in `cwd`, as the CLI asks for it. */
function spawnOf(
  command: string,
  programArguments: string[],
  cwd: string = DOTTED,
): MovedSpawn {
  return {command, programArguments, cwd};
}

/** A folder path of exactly `length` characters, with no segment Win32 trims. */
function folderOfLength(length: number): string {
  return `C:\\${'a'.repeat(length - 3)}`;
}

describe('the spawns of the CLI on Windows (card #4617)', () => {
  it('#4617: a trailing dot moves the working directory to the temporary folder', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('docker', ['ps']), 'win32', 'T').cwd,
      'T',
    );
  });

  it('#4617: a trailing space moves the working directory to the temporary folder', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('docker', ['ps'], 'C:\\w\\f412end '), 'win32', 'T')
        .cwd,
      'T',
    );
  });

  it('#4617: a dotted middle segment moves the working directory to the temporary folder', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('docker', ['ps'], 'C:\\w.\\sub'), 'win32', 'T').cwd,
      'T',
    );
  });

  it('#4617: an ordinary path keeps its spawn as it is', () => {
    const spawned = spawnOf('git', ['status'], 'C:\\w\\f412end');
    deepStrictEqual(movedSpawn(spawned, 'win32', 'T'), spawned);
  });

  it('#4617: a trailing dot on Linux keeps its spawn as it is', () => {
    const spawned = spawnOf('git', ['status'], '/w/f412end.');
    deepStrictEqual(movedSpawn(spawned, 'linux', 'T'), spawned);
  });

  it('#4617: a spawn with no working directory keeps its spawn as it is', () => {
    const spawned: MovedSpawn = {
      command: 'docker',
      programArguments: ['ps'],
      cwd: undefined,
    };
    deepStrictEqual(movedSpawn(spawned, 'win32', 'T'), spawned);
  });

  it('#4651: a git call in a dotted folder gets no -C, so never the trimmed sibling’s folder', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('C:\\Program Files\\Git\\bin\\git.exe', [
          'rev-parse',
          '--show-cdup',
        ]),
        'win32',
        'T',
      ).programArguments,
      ['rev-parse', '--show-cdup'],
    );
  });

  it('#4651: a git call in a dotted folder runs from the temporary folder', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('git', ['status']), 'win32', 'C:\\Users\\r\\Temp').cwd,
      'C:\\Users\\r\\Temp',
    );
  });

  it('#4651: a git call in a dotted folder has the temporary folder’s parent as its ceiling', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('git', ['status']), 'win32', 'C:\\Users\\r\\Temp')
        .environment,
      {GIT_CEILING_DIRECTORIES: 'C:\\Users\\r'},
    );
  });

  it('#4651: a spawn that is not git has no environment of its own', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('docker', ['ps']), 'win32', 'T').environment,
      undefined,
    );
  });

  it('#4652: a git call in a folder of 259 characters gets -C of the folder', () => {
    const folder = folderOfLength(259);
    deepStrictEqual(
      movedSpawn(spawnOf('git', ['status'], folder), 'win32', 'T')
        .programArguments,
      ['-C', folder, 'status'],
    );
  });

  it('#4652: a git call in a folder of 259 characters runs from the temporary folder', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('git', ['status'], folderOfLength(259)), 'win32', 'T')
        .cwd,
      'T',
    );
  });

  it('#4652: a git call in a folder of 259 characters has no environment of its own', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('git', ['status'], folderOfLength(259)), 'win32', 'T')
        .environment,
      undefined,
    );
  });

  it('#4652: a git call in a folder of 258 characters keeps its spawn as it is', () => {
    const spawned = spawnOf('git', ['status'], folderOfLength(258));
    deepStrictEqual(movedSpawn(spawned, 'win32', 'T'), spawned);
  });

  it('#4652: a git call in a dotted folder of over 258 characters gets the form of a dotted folder, so trimming wins', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('git', ['status'], `${folderOfLength(300)}.`),
        'win32',
        'C:\\Users\\r\\Temp',
      ),
      {
        command: 'git',
        programArguments: ['status'],
        cwd: 'C:\\Users\\r\\Temp',
        environment: {GIT_CEILING_DIRECTORIES: 'C:\\Users\\r'},
      },
    );
  });

  it('#4617: a git call that already has -C keeps its arguments', () => {
    deepStrictEqual(
      movedSpawn(spawnOf('GIT.EXE', ['-C', 'X', 'status']), 'win32', 'T')
        .programArguments,
      ['-C', 'X', 'status'],
    );
  });

  it('#4617: docker compose -f with a relative file gets the absolute file', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('docker', ['compose', '-f', 'a.yml', 'up']),
        'win32',
        'T',
      ).programArguments,
      ['compose', '-f', 'C:\\w\\f412end.\\a.yml', 'up'],
    );
  });

  it('#4617: docker-compose --file with a relative file gets the absolute file', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('docker-compose.exe', ['--file', 'b.yml']),
        'win32',
        'T',
      ).programArguments,
      ['--file', 'C:\\w\\f412end.\\b.yml'],
    );
  });

  it('#4617: an absolute Compose file is kept', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('docker', ['compose', '-f', 'D:\\c.yml']),
        'win32',
        'T',
      ).programArguments,
      ['compose', '-f', 'D:\\c.yml'],
    );
  });

  it('#4617: docker build only has its working directory moved', () => {
    deepStrictEqual(
      movedSpawn(
        spawnOf('docker', ['build', '-f', 'Dockerfile', '.']),
        'win32',
        'T',
      ),
      {
        command: 'docker',
        programArguments: ['build', '-f', 'Dockerfile', '.'],
        cwd: 'T',
      },
    );
  });

  it('#4617: the marker line says the folder and the temporary folder, and reads back', () => {
    deepStrictEqual(movedCwdOf(movedCwdLine(DOTTED, 'T')), {
      folder: DOTTED,
      temporary: 'T',
    });
  });

  it('#4617: a line that is not the marker says nothing', () => {
    deepStrictEqual(movedCwdOf('Run: docker ps'), undefined);
  });

  it('#4617: a marker whose text is no JSON says nothing', () => {
    deepStrictEqual(
      movedCwdOf('remote-oss-cli-moved-cwd: not json'),
      undefined,
    );
  });

  it('#4617: a marker whose JSON lacks the temporary folder says nothing', () => {
    deepStrictEqual(
      movedCwdOf('remote-oss-cli-moved-cwd: {"folder":"x"}'),
      undefined,
    );
  });

  it('#4617: the warning names the folder, where the commands run and what a relative path does', () => {
    deepStrictEqual(
      movedCwdWarning(DOTTED, 'T'),
      "the folder C:\\w\\f412end. can't be a working directory on Windows; the dev container CLI's commands run from T, and a relative path in initializeCommand resolves there",
    );
  });
});
