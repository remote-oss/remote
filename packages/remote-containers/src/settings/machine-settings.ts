/**
 * @fileoverview The container's machine settings file: the text that sets this extension's keys in it, and the write
 * of that text over the exec channel before the server starts, once for each server-data folder: the file first, then
 * the marker that says it was written.
 */

import {applyEdits, modify, parse} from 'jsonc-parser';
import {type HostChannel, posixQuote} from 'lib-host';
import {writeHostFile} from '../exec/host-file.ts';
import {runScriptLines, type ScriptLines} from '../exec/script-lines.ts';
import {PATH_TOOLS, withGeneratedInstructions} from './copilot-instructions.ts';

/** The settings this extension writes into the container's machine settings, by key. */
export type MachineSettings = Readonly<Record<string, unknown>>;

/** The formatting of the keys this extension adds: two spaces, as the editor writes its own settings files. */
const FORMATTING = {insertSpaces: true, tabSize: 2} as const;

/**
 * The file's new text: `current` (JSONC or empty) with each key of `settings` set, other keys and comments kept. An
 * empty or missing file becomes `{}` even with no settings, so a first start always leaves the file.
 */
export function machineSettingsText(
  current: string,
  settings: MachineSettings,
): string {
  let text = current.trim() === '' ? '{}' : current;
  for (const [key, value] of Object.entries(settings)) {
    text = applyEdits(
      text,
      modify(text, [key], value, {formattingOptions: FORMATTING}),
    );
  }
  return text;
}

/** How the write ended. */
export type MachineSettingsWrite =
  {kind: 'unchanged'} | {kind: 'written'} | {kind: 'failed'; detail: string};

/** The file, in the server's data folder as the editor's server reads it. */
export function settingsFileOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/settings.json`;
}

/**
 * The record beside the machine settings of what the declared forwards owe the file: the port attributes that hold
 * `requireLocalPort`, put back once the forwards have settled, and then deleted.
 */
export function pendingFileOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/.requireLocalPortPending`;
}

/** The marker in the data folder whose presence says the settings were written there once, so never again. */
function markerOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/.writeMachineSettingsMarker`;
}

/** The file's mode, as the editor gives its own settings files. */
const SETTINGS_FILE_MODE = '0644';

/** The line the reading prints for a marked folder: no line of base64 holds a colon. */
const MARKED = 'marker:present';

/** The line the reading prints before the base64 of a file that is there, so that an absent file and an empty one differ. */
const PRESENT = 'file:present';

/** The status of a reading that found something other than a file where the file belongs. */
const NOT_A_FILE = 3;

/**
 * Reads the file as the lines of its base64, which survive the line-by-line output; a missing file gives none, and a
 * folder whose `marker` is there gives no text at all (with no marker given, the file is read whatever the folder holds).
 * `present` tells a file that is there and empty from one that is not there.
 */
export async function readMarkedFile(
  channel: HostChannel,
  file: string,
  marker: string | undefined,
  cancellation: AbortSignal,
): Promise<
  | {kind: 'marked'}
  | {kind: 'read'; text: string; present: boolean}
  | {kind: 'failed'; detail: string}
> {
  const ended = await runScriptLines(channel, {
    script: [
      'umask 022',
      marker === undefined
        ? 'if false; then :'
        : `if [ -e ${posixQuote(marker)} ]; then echo ${MARKED}`,
      `elif [ -f ${posixQuote(file)} ]; then echo ${PRESENT}; base64 < ${posixQuote(file)}`,
      `elif [ -e ${posixQuote(file)} ]; then exit ${String(NOT_A_FILE)}; fi`,
    ].join('\n'),
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  if (ended.status !== 0) {
    return {
      kind: 'failed',
      detail:
        ended.status === NOT_A_FILE
          ? `${file} is not a file`
          : `settings file not read (exit ${String(ended.status)})`,
    };
  }
  if (ended.lines[0] === MARKED) {
    return {kind: 'marked'};
  }
  const present = ended.lines[0] === PRESENT;
  return {
    kind: 'read',
    text: Buffer.from(
      (present ? ended.lines.slice(1) : ended.lines).join(''),
      'base64',
    ).toString('utf8'),
    present,
  };
}

/** The script that prints the name of each of the tools that the container's PATH holds, one a line. */
const TOOLS_SCRIPT = [
  'umask 022',
  `for TOOL in ${PATH_TOOLS.join(' ')}; do`,
  '  command -v "$TOOL" >/dev/null 2>&1 && printf \'%s\\n\' "$TOOL"',
  'done',
  'exit 0',
].join('\n');

/** Runs `script` in the channel's POSIX shell with no input and no environment. */
function runPlainScript(
  channel: HostChannel,
  script: string,
  cancellation: AbortSignal,
): Promise<ScriptLines> {
  return runScriptLines(channel, {
    script,
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
}

/** The tools of `PATH_TOOLS` that the container's PATH holds, or why they could not be told. */
async function toolsOnPath(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<
  {kind: 'found'; tools: string[]} | {kind: 'failed'; detail: string}
> {
  const ended = await runPlainScript(channel, TOOLS_SCRIPT, cancellation);
  if (ended.kind === 'failed') {
    return ended;
  }
  return ended.status === 0
    ? {kind: 'found', tools: ended.lines.filter(line => line !== '')}
    : {
        kind: 'failed',
        detail: `the tools on the PATH were not read (exit ${String(ended.status)})`,
      };
}

/**
 * Writes `text` to `file` beside it and moves it over, as the channel's user, with the editor's mode; `refusal` names
 * what failed when the script ends with a failing status.
 */
export async function writeFileOver(
  channel: HostChannel,
  file: string,
  text: string,
  refusal: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const written = await writeHostFile(
    channel,
    file,
    text,
    SETTINGS_FILE_MODE,
    cancellation,
  );
  return written.kind === 'refused'
    ? {
        kind: 'failed',
        detail: `${refusal} (exit ${String(written.status)}) ${written.diagnostic ?? ''}`,
      }
    : written;
}

/**
 * Sets `settings` in the machine settings file under `dataFolder` once for that folder: a folder whose marker is there
 * is left as it is; otherwise the file is read (a missing one is empty), the tools on the PATH are told, the file is
 * written with `settings` and the generated Copilot instructions entry `generated` makes of those tools, when its text
 * changes (an empty file becomes `{}`, so the folder always gets one), the pending record of `pending` is written
 * when there is any, and then the marker is created. A failure creates no marker, so the next connect tries again.
 */
export async function writeMachineSettings(
  channel: HostChannel,
  dataFolder: string,
  settings: MachineSettings,
  generated: (tools: readonly string[]) => string,
  cancellation: AbortSignal,
  pending: MachineSettings = {},
): Promise<MachineSettingsWrite> {
  const file = settingsFileOf(dataFolder);
  const marker = markerOf(dataFolder);
  const current = await readMarkedFile(channel, file, marker, cancellation);
  if (current.kind !== 'read') {
    return current.kind === 'marked' ? {kind: 'unchanged'} : current;
  }
  const found = await toolsOnPath(channel, cancellation);
  if (found.kind === 'failed') {
    return found;
  }
  const text = machineSettingsText(
    current.text,
    withGeneratedInstructions(settings, generated(found.tools)),
  );
  if (text !== current.text) {
    const written = await writeFileOver(
      channel,
      file,
      text,
      'settings file not written',
      cancellation,
    );
    if (written.kind === 'failed') {
      return written;
    }
  }
  if (Object.keys(pending).length > 0) {
    const recorded = await writeFileOver(
      channel,
      pendingFileOf(dataFolder),
      JSON.stringify(pending),
      'pending record not written',
      cancellation,
    );
    if (recorded.kind === 'failed') {
      return recorded;
    }
  }
  const marked = await writeFileOver(
    channel,
    marker,
    '',
    'settings marker not created',
    cancellation,
  );
  return marked.kind === 'failed' || text !== current.text
    ? marked
    : {kind: 'unchanged'};
}

/**
 * Changes the machine settings file under `dataFolder` whatever the folder's marker says: the file is read (a missing
 * one is empty), `change` is given what it holds (its JSONC as a value, none for an empty file) and returns the keys to
 * set, and the file is written when its text changes. The marker is not touched.
 */
export async function updateMachineSettings(
  channel: HostChannel,
  dataFolder: string,
  change: (current: unknown) => MachineSettings,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const file = settingsFileOf(dataFolder);
  const current = await readMarkedFile(channel, file, undefined, cancellation);
  if (current.kind !== 'read') {
    return current.kind === 'failed' ? current : {kind: 'unchanged'};
  }
  const text = machineSettingsText(
    current.text,
    change(parse(current.text, [], {allowTrailingComma: true})),
  );
  return text === current.text
    ? {kind: 'unchanged'}
    : writeFileOver(
        channel,
        file,
        text,
        'settings file not written',
        cancellation,
      );
}

/** Deletes `file` as the channel's user; a missing file is no failure. */
export async function removeFileOver(
  channel: HostChannel,
  file: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const ended = await runPlainScript(
    channel,
    `rm -f ${posixQuote(file)}`,
    cancellation,
  );
  if (ended.kind === 'failed') {
    return ended;
  }
  return ended.status === 0
    ? {kind: 'written'}
    : {
        kind: 'failed',
        detail: `${file} not removed (exit ${String(ended.status)})`,
      };
}
