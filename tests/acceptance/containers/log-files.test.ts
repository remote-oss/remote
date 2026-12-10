/**
 * @fileoverview The log files of the profile, opened from a local window (card #2093, F-0104): "Show All Logs..." lists
 * the files of every session, newest first, and opens the one picked as a Log editor that is not read-only;
 * "Show Previous Log" opens the newest file of an earlier activation, or says there is none.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  editorLogsFolder,
  reloadWindow,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {runFromPalette} from '../windows/palette.ts';
import {
  activeEditorTab,
  allQuickPickRows,
  answerDialog,
  dialogOf,
  pressEnter,
  pressEscape,
  quickPickFacts,
  statusBarText,
  typeInQuickPick,
  waitForDialogReading,
  waitForQuickPick,
} from '../windows/renderer.ts';

const EXTENSION = 'remote-oss.remote-containers';
const OLD_SESSION = '20200101T000000';
const OLDER_SESSION = '20190101T000000';
const ALL_LOGS = 'Dev Containers Developer: Show All Logs...';
const PREVIOUS_LOG = 'Dev Containers: Show Previous Log';

/** The folder that holds the sessions of the profile's logs: four levels above the folder of an activation's own log. */
function sessionsFolder(): string {
  const own = logFilesOnDisk().find(
    file => !file.includes(OLD_SESSION) && !file.includes(OLDER_SESSION),
  );
  if (own === undefined) {
    throw new Error('no log file of the extension is on disk');
  }
  return path.resolve(path.dirname(own), '..', '..', '..', '..');
}

/** The file of the activation that runs now: the newest `remoteContainers` file of the profile. */
function ownFile(): string {
  const newest = logFilesOnDisk()
    .filter(file => path.basename(file).startsWith('remoteContainers-'))
    .sort((left, right) =>
      path.basename(left).localeCompare(path.basename(right)),
    )
    .pop();
  if (newest === undefined) {
    throw new Error('no log file of the extension is on disk');
  }
  return newest;
}

/** The log folder of the extension in window `window` of the older session `session`. */
function folderOf(session: string, window: string): string {
  return path.join(sessionsFolder(), session, window, 'exthost', EXTENSION);
}

/** A log file of the profile's older sessions, written with `size` bytes. */
function writeLog(folder: string, name: string, size: number): string {
  mkdirSync(folder, {recursive: true});
  const file = path.join(folder, name);
  writeFileSync(file, 'x'.repeat(size));
  return file;
}

/** Every log file of the extension that the profile holds now, as paths. */
function logFilesOnDisk(): string[] {
  return readdirSync(editorLogsFolder(), {
    recursive: true,
    encoding: 'utf8',
  })
    .filter(
      file =>
        path.basename(path.dirname(file)) === EXTENSION &&
        /^(remoteContainers|shutdownMonitor)-.*\.log$/u.test(
          path.basename(file),
        ),
    )
    .map(file => path.join(editorLogsFolder(), file));
}

/** Two digits. */
function padded(value: number): string {
  return String(value).padStart(2, '0');
}

/** The instant of the log name stamp `stamp`, as local `yyyy-MM-dd HH:mm:ss`. */
function localTime(stamp: string): string {
  const instant = new Date(stamp.replace(/T(\d{2})-(\d{2})-/u, 'T$1:$2:'));
  return `${String(instant.getFullYear())}-${padded(instant.getMonth() + 1)}-${padded(instant.getDate())} ${padded(instant.getHours())}:${padded(instant.getMinutes())}:${padded(instant.getSeconds())}`;
}

describe('F-0104 the log files of the profile (card #2093, part B)', function () {
  this.timeout(300_000);
  afterEach(() => {
    for (const session of [OLD_SESSION, OLDER_SESSION]) {
      rmSync(path.join(sessionsFolder(), session), {
        recursive: true,
        force: true,
      });
    }
  });

  it('F-0104 AC-4, AC-5, AC-12, AC-13, AC-21, AC-22 (c186-all): Show All Logs... lists the files of every session and window, newest name first, each described by its name’s local time and its size, filtered by label only, sizes fixed at opening, and the file picked opens as a Log editor that is not read-only', async () => {
    const name = await openFolderWindow(devContainerFolder('c186-all'));
    const stampNew = '2020-01-01T10-00-00.000Z';
    const stampOld = '2019-06-01T08-30-15.250Z';
    const newest = writeLog(
      folderOf(OLD_SESSION, 'window1'),
      `remoteContainers-${stampNew}.log`,
      120,
    );
    writeLog(
      folderOf(OLD_SESSION, 'window1'),
      `shutdownMonitor-${stampNew}.log`,
      7,
    );
    writeLog(
      folderOf(OLDER_SESSION, 'window2'),
      `remoteContainers-${stampOld}.log`,
      34567,
    );
    utimesSync(
      newest,
      new Date('2030-01-01T00:00:00Z'),
      new Date('2030-01-01T00:00:00Z'),
    );
    try {
      const real = logFilesOnDisk().length - 3;
      await runFromPalette(name, ALL_LOGS);
      await waitFor(
        'the pick of log files',
        async () =>
          (await quickPickFacts(name))?.placeholder === 'Choose a log file',
        30_000,
      );

      const facts = await quickPickFacts(name);
      const rows = await allQuickPickRows(name);
      const rest = rows.filter(
        entry =>
          !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d - \d+ bytes$/u.test(
            entry.description,
          ),
      );
      const listed = rows.map(entry => [entry.label, entry.description]);
      await typeInQuickPick(name, '20');
      const dated = (await allQuickPickRows(name)).length;
      await typeInQuickPick(name, 'shutdown');
      const monitors = (await allQuickPickRows(name)).map(entry => entry.label);
      await typeInQuickPick(name, '');
      appendFileSync(newest, 'grown while the pick is open');
      const unchanged = (await allQuickPickRows(name)).map(
        entry => entry.description,
      );
      const listing = {
        placeholder: facts?.placeholder,
        rest,
        labels: listed.map(each => each[0]),
        older: listed.slice(real),
        focusedFirst: rows[0]?.focused,
        dated,
        monitors,
        sizeAtOpening: unchanged.includes(`${localTime(stampNew)} - 120 bytes`),
      };
      const own = path.basename(ownFile());
      await pressEnter(name);
      await waitFor(
        'the log file as the editor’s tab',
        async () => (await activeEditorTab(name)) !== undefined,
        30_000,
      );
      const found = await activeEditorTab(name);
      const mode = await statusBarText(name, 'status.editor.mode');
      await runFromPalette(name, 'Change End of Line Sequence');
      await waitForQuickPick(name, 30_000);
      const endings = (await allQuickPickRows(name)).map(entry => entry.label);
      await pressEscape(name);
      deepStrictEqual(
        {listing, opened: {editorTab: found, mode, endings}},
        {
          listing: {
            placeholder: 'Choose a log file',
            rest: [],
            labels: [
              ...Array.from({length: real}, () => 'remoteContainers'),
              'remoteContainers',
              'shutdownMonitor',
              'remoteContainers',
            ],
            older: [
              ['remoteContainers', `${localTime(stampNew)} - 120 bytes`],
              ['shutdownMonitor', `${localTime(stampNew)} - 7 bytes`],
              ['remoteContainers', `${localTime(stampOld)} - 34567 bytes`],
            ],
            focusedFirst: true,
            dated: 0,
            monitors: ['shutdownMonitor'],
            sizeAtOpening: true,
          },
          opened: {
            editorTab: `${own}, preview`,
            mode: 'Log',
            endings: ['LF', 'CRLF'],
          },
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0104 AC-7, AC-19 (c186-previous-none): with no file of an earlier activation Show Previous Log shows S242 as an information modal with OK and opens nothing, and after Reload Window the same command opens the activation before, with no dialog', async () => {
    const name = await openFolderWindow(devContainerFolder('c186-previous'));
    try {
      const own = ownFile();
      for (const file of logFilesOnDisk()) {
        if (file !== own) {
          rmSync(file, {force: true});
        }
      }
      await runFromPalette(name, PREVIOUS_LOG);
      const dialog = await waitForDialogReading(name, 30_000);
      await answerDialog(name, 'OK');
      const afterNone = await activeEditorTab(name);
      await reloadWindow(name);
      await runFromPalette(name, PREVIOUS_LOG);
      await waitFor(
        'the earlier activation’s log as the editor’s tab',
        async () => (await activeEditorTab(name)) !== undefined,
        60_000,
      );
      deepStrictEqual(
        {
          dialog: [dialog.message, dialog.details, dialog.kind, dialog.buttons],
          afterNone,
          opened: await activeEditorTab(name),
          dialogAfter: await dialogOf(name),
        },
        {
          dialog: ['', 'No previous log file found.', 'info', ['OK']],
          afterNone: undefined,
          opened: `${path.basename(own)}, preview`,
          dialogAfter: undefined,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0104 AC-20, BR-6 (c186-previous-monitor): when the newest file of an earlier activation is a shutdownMonitor file, Show Previous Log opens the next older remoteContainers file', async () => {
    const name = await openFolderWindow(devContainerFolder('c186-monitor'));
    try {
      const own = ownFile();
      for (const file of logFilesOnDisk()) {
        if (file !== own) {
          rmSync(file, {force: true});
        }
      }
      const older = writeLog(
        folderOf(OLD_SESSION, 'window1'),
        'remoteContainers-2020-01-01T10-00-00.000Z.log',
        10,
      );
      writeLog(
        folderOf(OLD_SESSION, 'window1'),
        'shutdownMonitor-2020-01-02T10-00-00.000Z.log',
        10,
      );
      await runFromPalette(name, PREVIOUS_LOG);
      await waitFor(
        'a log as the editor’s tab',
        async () =>
          (await activeEditorTab(name)) === `${path.basename(older)}, preview`,
        30_000,
      );
      deepStrictEqual(
        await activeEditorTab(name),
        `${path.basename(older)}, preview`,
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
