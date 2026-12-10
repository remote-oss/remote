/**
 * @fileoverview The two commands that open a log file as a text editor: "Show All Logs..." picks one of the
 * profile's files, "Show Previous Log" opens the newest file of an earlier activation, and tells when there is none.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {
  describedFile,
  newestFirst,
  previousLogOf,
  type LogFile,
} from './log-files.ts';

/** The English templates of the pick and the modal, by their string ids. */
const LOG_TEMPLATES = {
  S066: 'Choose a log file',
  S239: 'No log files found.',
  S242: 'No previous log file found.',
  okButton: 'OK',
} as const;

/** One row of the pick: the file it opens, or nothing for the row that says there are no files. */
export interface LogPickRow {
  label: string;
  description: string;
  file: LogFile | undefined;
}

/** What the commands read and show of the window. */
export interface LogCommandPorts {
  /** The path of the log file of this activation. */
  currentFile: string;
  /** Every log file of the profile that is on disk. */
  files(): Promise<LogFile[]>;
  /** Shows the single-select pick over `rows` with `placeholder` and gives the row picked, or nothing. */
  pick(
    placeholder: string,
    rows: readonly LogPickRow[],
  ): Promise<LogPickRow | undefined>;
  /** Opens the file in a preview editor, which is not read-only; its name makes the editor's language `log`. */
  open(file: string): Promise<void>;
  /** A modal information dialog with `detail` and one button. */
  showInformation(detail: string, button: string): Promise<void>;
  translate: Translate;
}

/** "Show All Logs...": the pick of the profile's log files, newest first, and the file picked opened. */
export async function openLogFile(ports: LogCommandPorts): Promise<void> {
  const files = newestFirst(await ports.files());
  const rows: LogPickRow[] =
    files.length === 0
      ? [
          {
            label: filled(ports.translate, LOG_TEMPLATES.S239),
            description: '',
            file: undefined,
          },
        ]
      : files.map(file => ({
          label: file.kind,
          description: describedFile(file),
          file,
        }));
  const picked = await ports.pick(
    filled(ports.translate, LOG_TEMPLATES.S066),
    rows,
  );
  if (picked?.file !== undefined) {
    await ports.open(picked.file.path);
  }
}

/** "Show Previous Log": the newest file of an earlier activation opened, or S242 when the profile has none. */
export async function openLastLogFile(ports: LogCommandPorts): Promise<void> {
  const previous = previousLogOf(await ports.files(), ports.currentFile);
  if (previous === undefined) {
    await ports.showInformation(
      filled(ports.translate, LOG_TEMPLATES.S242),
      filled(ports.translate, LOG_TEMPLATES.okButton),
    );
    return;
  }
  await ports.open(previous.path);
}
