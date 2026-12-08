/**
 * @fileoverview The launch's script and the held entries' signal files: the atomic append with which a test adds
 * entries between steps, and the signal file whose existence releases a held answer.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * One entry a test adds to the launch's script: a surface and a text the question must contain, the answer, and —
 * like a script entry — the window that answers and the signal a held entry waits for.
 */
export interface AppendedEntry {
  surface:
    | 'pick'
    | 'maskedInput'
    | 'textInput'
    | 'platformPick'
    | 'failureDialog'
    | 'notice'
    | 'hostPick'
    | 'filePick'
    | 'mitigationPick'
    | 'licenceModal'
    | 'preconnectDialog';
  match: string;
  answer:
    | 'yes'
    | 'no'
    | 'dismiss'
    | 'linux'
    | 'windows'
    | 'macOS'
    | 'decline'
    | {text: string}
    | {button: string}
    | {label: string}
    | {typed: string};
  window?: string;
  after?: string;
  passCursor?: true;
}

/** How many times a rename over a file that a reader has open is tried, and how long to wait between two tries. */
const RENAME_TRIES = 50;
const RENAME_WAIT_MILLISECONDS = 20;

/** The codes with which Windows refuses a rename over a file that is open for an instant. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Renames `source` over `target`, trying again while a reader holds `target` open, as Windows refuses the rename for that instant. */
function renamedOver(
  source: string,
  target: string,
  rename: (source: string, target: string) => void,
): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(source, target);
      return;
    } catch (caught) {
      const code = (caught as NodeJS.ErrnoException).code ?? '';
      if (!BUSY_CODES.has(code) || attempt === RENAME_TRIES) {
        throw caught;
      }
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        RENAME_WAIT_MILLISECONDS,
      );
    }
  }
}

/**
 * Adds `entries` to the script at `scriptFile` atomically: the whole new list is written to a temporary file in the
 * same folder and renamed over the script, so a reader that starts mid-write sees the old list or the new one,
 * never a partial write. Where the platform refuses the rename while a reader has the script open (Windows), the
 * rename is tried again; `rename` is what renames.
 */
export function appendScriptTo(
  scriptFile: string,
  entries: readonly AppendedEntry[],
  rename: (source: string, target: string) => void = renameSync,
): void {
  let held: AppendedEntry[] = [];
  if (existsSync(scriptFile)) {
    held =
      (
        JSON.parse(readFileSync(scriptFile, 'utf8')) as {
          entries?: AppendedEntry[];
        }
      ).entries ?? [];
  }
  const tempFile = path.join(
    path.dirname(scriptFile),
    `${path.basename(scriptFile)}.${String(process.pid)}.tmp`,
  );
  writeFileSync(tempFile, JSON.stringify({entries: [...held, ...entries]}));
  renamedOver(tempFile, scriptFile, rename);
}

/** The reserved signal name: an answer that must never come. */
const RESERVED_SIGNAL = 'never';

/**
 * Creates the signal file `<signals folder>/<name>`: a held entry that names it answers from then on. The name is
 * letters, digits and hyphens — never the reserved one.
 */
export function signalFile(signalsFolder: string, name: string): void {
  if (name === RESERVED_SIGNAL) {
    throw new Error(
      `the signal name 'never' is reserved for an answer that must never come`,
    );
  }
  mkdirSync(signalsFolder, {recursive: true});
  writeFileSync(path.join(signalsFolder, name), '');
}
