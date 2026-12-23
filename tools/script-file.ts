/**
 * @fileoverview The launch's script and the held entries' signal files: the script's text with the harness's defaults
 * for the client, the atomic append with which a test adds entries between steps, and the signal file whose existence
 * releases a held answer.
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
 * The defaults the harness gives a script on a Windows client (remote-ssh's `ScriptDefaults`): the host's platform is
 * Linux, which that client asks of every host its settings do not name (#5324, athena's ruling on #5197).
 */
const WINDOWS_DEFAULTS = {platformPick: 'linux'};

/** The text of a new script of `entries` on `platform`'s client: on Windows with the harness's defaults, else without. */
export function scriptTextOf(
  entries: readonly unknown[],
  platform: NodeJS.Platform = process.platform,
): string {
  return JSON.stringify(
    platform === 'win32' ? {defaults: WINDOWS_DEFAULTS, entries} : {entries},
  );
}

/** Writes an empty script for `platform`'s client at `scriptFile`, unless the run has written one there already. */
export function startScript(
  scriptFile: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!existsSync(scriptFile)) {
    writeFileSync(scriptFile, scriptTextOf([], platform));
  }
}

/**
 * Replaces the entries of the script at `scriptFile` with what `change` makes of them, atomically, keeping the
 * script's defaults: the whole new script is written to a temporary file in the same folder and renamed over the
 * script, so a reader that starts mid-write sees the old script or the new one, never a partial write. A script not
 * written yet has no entries and no defaults. Where the platform refuses the rename while a reader has the script
 * open (Windows), the rename is tried again; `rename` is what renames.
 */
export function rewriteScript(
  scriptFile: string,
  change: (entries: AppendedEntry[]) => AppendedEntry[],
  rename: (source: string, target: string) => void = renameSync,
): void {
  const written: {entries?: AppendedEntry[]; defaults?: unknown} = existsSync(
    scriptFile,
  )
    ? (JSON.parse(readFileSync(scriptFile, 'utf8')) as {
        entries?: AppendedEntry[];
        defaults?: unknown;
      })
    : {};
  const entries = change(written.entries ?? []);
  const tempFile = path.join(
    path.dirname(scriptFile),
    `${path.basename(scriptFile)}.${String(process.pid)}.tmp`,
  );
  writeFileSync(
    tempFile,
    JSON.stringify(
      written.defaults === undefined
        ? {entries}
        : {defaults: written.defaults, entries},
    ),
  );
  renamedOver(tempFile, scriptFile, rename);
}

/** Adds `entries` to the script at `scriptFile`, atomically and keeping its defaults (rewriteScript). */
export function appendScriptTo(
  scriptFile: string,
  entries: readonly AppendedEntry[],
  rename: (source: string, target: string) => void = renameSync,
): void {
  rewriteScript(scriptFile, held => [...held, ...entries], rename);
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
