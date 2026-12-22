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

  it('#3611: every folder that holds a docker program goes, the first is the one named, and a folder that holds none stays', () => {
    deepStrictEqual(
      withoutDocker(
        '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/home/u/bin',
        'darwin',
        machine(['/opt/homebrew/bin/docker', '/usr/local/bin/docker']),
      ),
      {searchPath: '/usr/bin:/home/u/bin', folder: '/usr/local/bin'},
    );
  });

  it('#3611: a search path that still holds docker once the folders were taken off fails, and names where', () => {
    let reads = 0;
    const changing: PathProbes = {
      exists: file => file === '/a/docker',
      // The folder is read as another one the second time, so that the folder that holds docker is not the one taken off.
      realpath: folder => {
        reads += 1;
        return folder === '/a' ? `/a-${String(reads)}` : folder;
      },
    };
    deepStrictEqual(
      (() => {
        try {
          return withoutDocker('/a:/b', 'linux', changing);
        } catch (caught) {
          return String(caught);
        }
      })(),
      'Error: the search path still holds docker in /a after the folders that hold it were taken off',
    );
  });
});
