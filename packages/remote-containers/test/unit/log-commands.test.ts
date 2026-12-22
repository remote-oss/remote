import {deepStrictEqual} from 'node:assert';
import {
  openLastLogFile,
  openLogFile,
  type LogCommandPorts,
  type LogPickRow,
} from '../../src/logging/log-commands.ts';
import type {LogFile} from '../../src/logging/log-files.ts';

/** The ports over `files` that record what the command showed and opened; `pickLabel` names the row it picks. */
function sceneOf(files: LogFile[], pickLabel?: string) {
  const seen: {
    placeholder?: string;
    rows?: Array<[string, string]>;
    opened: string[];
    dialogs: Array<[string, string]>;
  } = {opened: [], dialogs: []};
  const ports: LogCommandPorts = {
    currentFile: '/logs/now.log',
    files: () => Promise.resolve(files),
    pick: (placeholder, rows) => {
      seen.placeholder = placeholder;
      seen.rows = rows.map(each => [each.label, each.description]);
      return Promise.resolve<LogPickRow | undefined>(
        rows.find(each => each.label === pickLabel),
      );
    },
    open: file => {
      seen.opened.push(file);
      return Promise.resolve();
    },
    showInformation: (detail, button) => {
      seen.dialogs.push([detail, button]);
      return Promise.resolve();
    },
    translate: text => text,
  };
  return {ports, seen};
}

/** A log file that started at `start`, in local time, at `place`. */
function fileOf(
  kind: LogFile['kind'],
  start: number,
  place: string,
  size = 10,
): LogFile {
  return {path: place, kind, start, size};
}

const FIRST = new Date(2026, 9, 1, 23, 43, 7).getTime();
const SECOND = new Date(2026, 9, 2, 4, 43, 28).getTime();

describe('Show All Logs... (card #2093, F-0104 AC-4, AC-5, AC-6)', () => {
  it('F-0104 AC-4: the pick has the placeholder S066 and a row for each file, newest first, labelled by its kind and described by its start and size', async () => {
    const {ports, seen} = sceneOf([
      fileOf('remoteContainers', FIRST, '/logs/a.log', 6635),
      fileOf('shutdownMonitor', SECOND, '/logs/b.log', 12),
      fileOf('remoteContainers', SECOND, '/logs/c.log', 40),
    ]);
    await openLogFile(ports);
    deepStrictEqual(
      [seen.placeholder, seen.rows],
      [
        'Choose a log file',
        [
          ['remoteContainers', '2026-10-02 04:43:28 - 40 bytes'],
          ['shutdownMonitor', '2026-10-02 04:43:28 - 12 bytes'],
          ['remoteContainers', '2026-10-01 23:43:07 - 6635 bytes'],
        ],
      ],
    );
  });

  it('F-0104 AC-5: the file picked is opened, and only that one', async () => {
    const {ports, seen} = sceneOf(
      [
        fileOf('remoteContainers', FIRST, '/logs/a.log'),
        fileOf('shutdownMonitor', SECOND, '/logs/b.log'),
      ],
      'shutdownMonitor',
    );
    await openLogFile(ports);
    deepStrictEqual(seen.opened, ['/logs/b.log']);
  });

  it('F-0104 AC-4: a pick that is closed opens nothing', async () => {
    const {ports, seen} = sceneOf([
      fileOf('remoteContainers', FIRST, '/logs/a.log'),
    ]);
    await openLogFile(ports);
    deepStrictEqual(seen.opened, []);
  });

  it('F-0104 AC-6: with no file the pick’s only row is S239, and picking it opens nothing', async () => {
    const {ports, seen} = sceneOf([], 'No log files found.');
    await openLogFile(ports);
    deepStrictEqual(
      [seen.rows, seen.opened],
      [[['No log files found.', '']], []],
    );
  });
});

describe('Show Previous Log (card #2093, F-0104 AC-7, AC-8)', () => {
  it('F-0104 AC-8, BR-6: it opens the newest file of an earlier activation, with no pick', async () => {
    const {ports, seen} = sceneOf([
      fileOf('remoteContainers', SECOND, '/logs/now.log'),
      fileOf('remoteContainers', FIRST, '/logs/before.log'),
    ]);
    await openLastLogFile(ports);
    deepStrictEqual(
      [seen.opened, seen.rows, seen.dialogs],
      [['/logs/before.log'], undefined, []],
    );
  });

  it('F-0104 AC-7, BR-6: with none, a modal says S242 and offers OK, and nothing opens', async () => {
    const {ports, seen} = sceneOf([
      fileOf('remoteContainers', SECOND, '/logs/now.log'),
    ]);
    await openLastLogFile(ports);
    deepStrictEqual(
      [seen.dialogs, seen.opened],
      [[['No previous log file found.', 'OK']], []],
    );
  });
});
