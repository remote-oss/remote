import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type CacheFolderFiles,
  defaultCacheFolderOf,
} from '../../src/connect/client-cache-folder.ts';

type Found = ReturnType<CacheFolderFiles['inspect']>;

/** The files with `found` at the folder after it is made, and the folders made and the unique ones given. */
function filesWith(found: Found): {
  files: CacheFolderFiles;
  made: string[];
  unique: string[];
} {
  const made: string[] = [];
  const unique: string[] = [];
  return {
    made,
    unique,
    files: {
      makeFolder: folder => {
        made.push(folder);
      },
      inspect: () => found,
      makeUniqueFolder: prefix => {
        unique.push(prefix);
        return `${prefix}Ab12Cd`;
      },
    },
  };
}

/** The folder chosen for user 1000 on `platform`, with what was made and logged. */
function chosen(
  found: Found,
  platform = 'linux',
  userId: number | null = 1000,
): {folder: string; made: string[]; unique: string[]; lines: string[]} {
  const sink = new MemorySink();
  const {files, made, unique} = filesWith(found);
  const folder = defaultCacheFolderOf({
    platform,
    temporaryFolder: '/tmp',
    userId: userId ?? undefined,
    files,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  });
  return {
    folder,
    made,
    unique,
    lines: sink.lines.map(line => `${line.level}: ${line.message}`),
  };
}

const OWN_FOLDER = {isFolder: true, owner: 1000, mode: 0o700};

describe('the default cache folder of the client (card #4140)', () => {
  it('#4140 (b9f3c08): a folder of the user alone with mode 700 is made when missing and used', () => {
    const outcome = chosen(OWN_FOLDER);
    deepStrictEqual(
      [outcome.folder, outcome.made, outcome.unique, outcome.lines],
      [
        '/tmp/vscode-remote-containers-1000',
        ['/tmp/vscode-remote-containers-1000'],
        [],
        [],
      ],
    );
  });

  for (const [name, found] of [
    ['a folder of another user', {...OWN_FOLDER, owner: 1001}],
    ['a folder with mode 777', {...OWN_FOLDER, mode: 0o777}],
    ['a folder with mode 755', {...OWN_FOLDER, mode: 0o755}],
    ['a link or a file', {...OWN_FOLDER, isFolder: false}],
    ['nothing, where the folder could not be made', undefined],
  ] as const) {
    it(`#4140 (b9f3c08): ${name} is not used: the window keeps its cache in a new folder, and says so`, () => {
      const outcome = chosen(found);
      deepStrictEqual(
        [outcome.folder, outcome.unique, outcome.lines],
        [
          '/tmp/vscode-remote-containers-1000-Ab12Cd',
          ['/tmp/vscode-remote-containers-1000-'],
          [
            'warn: the cache folder /tmp/vscode-remote-containers-1000 is not a folder of this user alone; this window keeps its cache in a new folder',
          ],
        ],
      );
    });
  }

  it('#4140 (b9f3c08): on Windows, and where the machine has no user number, the temporary folder is the user’s own and nothing is made', () => {
    deepStrictEqual(
      [chosen(OWN_FOLDER, 'win32'), chosen(OWN_FOLDER, 'linux', null)].map(
        outcome => [outcome.folder, outcome.made],
      ),
      [
        ['/tmp/vscode-remote-containers', []],
        ['/tmp/vscode-remote-containers', []],
      ],
    );
  });

  it('#4140 (b9f3c08): a folder that cannot be made is checked all the same, and a throw of the file system does not escape', () => {
    const sink = new MemorySink();
    const folder = defaultCacheFolderOf({
      platform: 'linux',
      temporaryFolder: '/tmp',
      userId: 1000,
      files: {
        makeFolder: () => {
          throw new Error('EACCES');
        },
        inspect: () => OWN_FOLDER,
        makeUniqueFolder: prefix => `${prefix}x`,
      },
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    });
    deepStrictEqual(folder, '/tmp/vscode-remote-containers-1000');
  });
});
