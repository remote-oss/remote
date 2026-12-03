import {deepStrictEqual} from 'node:assert';
import {
  dockerFolderOf,
  type PathProbes,
  withoutDocker,
} from './docker-folder.ts';

/** A machine with `files`, and the links `links` map a folder to. */
function machine(
  files: readonly string[],
  links: Readonly<Record<string, string>> = {},
): PathProbes {
  return {
    exists: file => files.includes(file),
    realpath: folder => links[folder] ?? folder,
  };
}

describe('the folder that holds docker, and the search path without it (card #3611)', () => {
  it('#3611: on Linux every entry that leads to the folder goes, the one written as a link (/bin for /usr/bin) too, and the others stay', () => {
    deepStrictEqual(
      withoutDocker(
        '/usr/local/bin:/usr/bin:/bin:/home/u/.local/bin',
        'linux',
        machine(['/usr/bin/docker'], {'/bin': '/usr/bin'}),
      ),
      {searchPath: '/usr/local/bin:/home/u/.local/bin', folder: '/usr/bin'},
    );
  });

  it('#3611: on macOS the folder is the one the search path names first with docker in it, a Homebrew prefix as well as /usr/local/bin', () => {
    deepStrictEqual(
      [
        withoutDocker(
          '/usr/bin:/opt/homebrew/bin:/bin',
          'darwin',
          machine(['/opt/homebrew/bin/docker']),
        ),
        dockerFolderOf(
          '/usr/local/bin:/usr/bin',
          'darwin',
          machine(['/usr/local/bin/docker', '/usr/bin/docker']),
        ),
      ],
      [
        {searchPath: '/usr/bin:/bin', folder: '/opt/homebrew/bin'},
        '/usr/local/bin',
      ],
    );
  });

  it('#3611: on Windows the entries are separated by a semicolon, the program is docker.exe, and the same folder in another case or with a trailing separator goes too', () => {
    deepStrictEqual(
      withoutDocker(
        'C:\\Windows\\system32;C:\\Program Files\\Docker\\Docker\\resources\\bin;c:\\program files\\docker\\docker\\resources\\bin\\;C:\\Tools',
        'win32',
        machine([
          'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
        ]),
      ),
      {
        searchPath: 'C:\\Windows\\system32;C:\\Tools',
        folder: 'C:\\Program Files\\Docker\\Docker\\resources\\bin',
      },
    );
  });

  it('#3611: a search path with no docker is as it was, with no folder, and a file named docker in a folder that is not on the path is not found', () => {
    deepStrictEqual(
      [
        withoutDocker('/usr/bin:/bin', 'linux', machine(['/opt/docker'])),
        dockerFolderOf('/usr/bin', 'linux', machine(['/elsewhere/docker'])),
      ],
      [{searchPath: '/usr/bin:/bin', folder: ''}, undefined],
    );
  });
});
