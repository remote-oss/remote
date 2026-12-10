import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  describedFile,
  discoverLogFiles,
  newestFirst,
  parseLogName,
  previousLogOf,
  type LogFile,
} from '../../src/logging/log-files.ts';

/** A log file of `kind` that started at `start`, `size` bytes long, at `place`. */
function fileOf(
  kind: LogFile['kind'],
  start: number,
  size = 1,
  place = `/logs/${kind}-${String(start)}`,
): LogFile {
  return {path: place, kind, start, size};
}

describe('the names of the log files (card #2093, F-0104 BR-4, AC-12)', () => {
  it('F-0104 AC-12: a name of ours gives its kind and the instant its hyphens, dot and Z stand for', () => {
    deepStrictEqual(
      [
        parseLogName('remoteContainers-2026-10-02T04-43-28.609Z.log'),
        parseLogName('shutdownMonitor-2026-01-05T23-59-00.000Z.log'),
      ],
      [
        {kind: 'remoteContainers', start: Date.UTC(2026, 9, 2, 4, 43, 28, 609)},
        {kind: 'shutdownMonitor', start: Date.UTC(2026, 0, 5, 23, 59, 0, 0)},
      ],
    );
  });

  it('F-0104 AC-12: a name with the colons kept, no dot, no Z, another prefix or another extension, or a month that is not one, is no log file of ours', () => {
    deepStrictEqual(
      [
        'remoteContainers-2026-10-02T04:43:28.609Z.log',
        'remoteContainers-2026-10-02T04-43-28Z.log',
        'remoteContainers-2026-10-02T04-43-28.609.log',
        'remoteContainer-2026-10-02T04-43-28.609Z.log',
        'remoteContainers-2026-10-02T04-43-28.609Z.txt',
        'remoteContainers-2026-13-02T04-43-28.609Z.log',
        'dev-containers-attempt-20261002T044328.log',
      ].map(parseLogName),
      [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});

describe('the order and the description of the log files (card #2093, F-0104 AC-4, AC-21)', () => {
  it('F-0104 AC-4, AC-21: the newest start comes first, and at one start a remoteContainers file before the shutdownMonitor file, whatever the order they were found in', () => {
    const files = [
      fileOf('shutdownMonitor', 200),
      fileOf('remoteContainers', 100),
      fileOf('remoteContainers', 200),
      fileOf('remoteContainers', 300),
    ];
    deepStrictEqual(
      newestFirst(files).map(file => [file.kind, file.start]),
      [
        ['remoteContainers', 300],
        ['remoteContainers', 200],
        ['shutdownMonitor', 200],
        ['remoteContainers', 100],
      ],
    );
  });

  it('F-0104 AC-4, AC-21: the description is the start in local time and the size in bytes with no digit grouping', () => {
    deepStrictEqual(
      [
        describedFile(
          fileOf(
            'remoteContainers',
            new Date(2026, 9, 1, 23, 43, 7).getTime(),
            6635,
          ),
        ),
        describedFile(
          fileOf(
            'shutdownMonitor',
            new Date(2027, 0, 5, 3, 4, 9).getTime(),
            1234567,
          ),
        ),
      ],
      [
        '2026-10-01 23:43:07 - 6635 bytes',
        '2027-01-05 03:04:09 - 1234567 bytes',
      ],
    );
  });
});

describe('the file Show Previous Log opens (card #2093, F-0104 BR-6, AC-20)', () => {
  const current = fileOf('remoteContainers', 300, 9, '/logs/now.log');

  it('F-0104 BR-6, AC-15: the newest remoteContainers file that is not this activation’s, though this one is newer', () => {
    deepStrictEqual(
      previousLogOf(
        [
          fileOf('remoteContainers', 100, 1, '/logs/old.log'),
          current,
          fileOf('remoteContainers', 200, 1, '/logs/before.log'),
        ],
        '/logs/now.log',
      )?.path,
      '/logs/before.log',
    );
  });

  it('F-0104 AC-20, BR-6: a shutdownMonitor file is never the one, though it is the newest', () => {
    deepStrictEqual(
      previousLogOf(
        [
          fileOf('shutdownMonitor', 250, 1, '/logs/monitor.log'),
          current,
          fileOf('remoteContainers', 100, 1, '/logs/old.log'),
        ],
        '/logs/now.log',
      )?.path,
      '/logs/old.log',
    );
  });

  it('F-0104 AC-7, BR-6: with no file of an earlier activation there is none', () => {
    deepStrictEqual(
      [
        previousLogOf([current], '/logs/now.log'),
        previousLogOf([], '/logs/now.log'),
        previousLogOf(
          [fileOf('shutdownMonitor', 100, 1, '/logs/monitor.log')],
          '/logs/now.log',
        ),
      ],
      [undefined, undefined, undefined],
    );
  });
});

describe('the log files on disk (card #2093, F-0104 BR-5, AC-13)', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'log-files-'));
  });
  afterEach(() => {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 20,
    });
  });

  /** The extension's log folder of window `window` in session `session`. */
  function folderOf(session: string, window: string): string {
    return path.join(
      root,
      session,
      window,
      'exthost',
      'remote-oss.remote-containers',
    );
  }

  it('F-0104 AC-13, BR-5: the files of every session and window of the profile are found, with their sizes, and nothing else in the folders', async () => {
    const mine = folderOf('20261002T000000', 'window1');
    const other = folderOf('20261001T000000', 'window2');
    for (const folder of [mine, other]) {
      mkdirSync(folder, {recursive: true});
    }
    writeFileSync(
      path.join(mine, 'remoteContainers-2026-10-02T04-43-28.609Z.log'),
      'abc',
    );
    writeFileSync(
      path.join(mine, 'shutdownMonitor-2026-10-02T04-43-28.609Z.log'),
      'abcde',
    );
    writeFileSync(path.join(mine, 'notes.txt'), 'x');
    writeFileSync(
      path.join(other, 'remoteContainers-2026-10-01T01-00-00.000Z.log'),
      '',
    );
    mkdirSync(
      path.join(
        root,
        '20261003T000000',
        'window1',
        'exthost',
        'other.extension',
      ),
      {
        recursive: true,
      },
    );
    writeFileSync(
      path.join(
        root,
        '20261003T000000',
        'window1',
        'exthost',
        'other.extension',
        'remoteContainers-2026-10-03T01-00-00.000Z.log',
      ),
      'x',
    );
    writeFileSync(path.join(root, 'stray-file'), 'x');
    const found = await discoverLogFiles(mine);
    deepStrictEqual(
      newestFirst(found).map(file => [
        path.basename(file.path),
        file.kind,
        file.size,
      ]),
      [
        [
          'remoteContainers-2026-10-02T04-43-28.609Z.log',
          'remoteContainers',
          3,
        ],
        ['shutdownMonitor-2026-10-02T04-43-28.609Z.log', 'shutdownMonitor', 5],
        [
          'remoteContainers-2026-10-01T01-00-00.000Z.log',
          'remoteContainers',
          0,
        ],
      ],
    );
  });

  it('F-0104 AC-6: a profile with no logs folder, or with sessions that have no extension folder, has no files', async () => {
    deepStrictEqual(
      [
        await discoverLogFiles(path.join(root, 'missing', 'w', 'exthost', 'x')),
        await discoverLogFiles(folderOf('20261002T000000', 'window1')),
      ],
      [[], []],
    );
  });

  it('F-0104 AC-6: a name that has no readable file behind it, a link to a file that is gone, is left out', async () => {
    const folder = folderOf('20261002T000000', 'window1');
    mkdirSync(folder, {recursive: true});
    symlinkSync(
      path.join(root, 'gone'),
      path.join(folder, 'remoteContainers-2026-10-02T04-43-28.609Z.log'),
    );
    deepStrictEqual(await discoverLogFiles(folder), []);
  });
});
