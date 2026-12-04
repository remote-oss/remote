/**
 * @fileoverview The container's machine settings file: the text that sets this extension's keys in it, and the write
 * of that text over the exec channel before the server starts, once for each server-data folder: the file first, then
 * the marker that says it was written.
 */

import {applyEdits, modify} from 'jsonc-parser';
import {type HostChannel, posixQuote} from 'lib-host';
import {writeHostFile} from '../exec/host-file.ts';

/** The settings this extension writes into the container's machine settings, by key. */
export type MachineSettings = Readonly<Record<string, unknown>>;

/** The formatting of the keys this extension adds: two spaces, as the editor writes its own settings files. */
const FORMATTING = {insertSpaces: true, tabSize: 2} as const;

/** The file's new text: `current` (JSONC or empty) with each key of `settings` set, other keys and comments kept. */
export function machineSettingsText(
  current: string,
  settings: MachineSettings,
): string {
  const entries = Object.entries(settings);
  if (entries.length === 0) {
    return current;
  }
  let text = current.trim() === '' ? '{}' : current;
  for (const [key, value] of entries) {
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
function settingsFileOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/settings.json`;
}

/** The marker in the data folder whose presence says the settings were written there once, so never again. */
function markerOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/.writeMachineSettingsMarker`;
}

/** The file's mode, as the editor gives its own settings files. */
const SETTINGS_FILE_MODE = '0644';

/** The line the reading prints for a marked folder: no line of base64 holds a colon. */
const MARKED = 'marker:present';

/** The status of a reading that found something other than a file where the file belongs. */
const NOT_A_FILE = 3;

/**
 * Reads the file as the lines of its base64, which survive the line-by-line output; a missing file gives none, and a
 * folder whose marker is there gives no text at all.
 */
async function readSettingsFile(
  channel: HostChannel,
  file: string,
  marker: string,
  cancellation: AbortSignal,
): Promise<
  | {kind: 'marked'}
  | {kind: 'read'; text: string}
  | {kind: 'failed'; detail: string}
> {
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: [
        'umask 022',
        `if [ -e ${posixQuote(marker)} ]; then echo ${MARKED}`,
        `elif [ -f ${posixQuote(file)} ]; then base64 < ${posixQuote(file)}`,
        `elif [ -e ${posixQuote(file)} ]; then exit ${String(NOT_A_FILE)}; fi`,
      ].join('\n'),
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => lines.push(line),
  );
  if (outcome.kind === 'failed') {
    return {kind: 'failed', detail: outcome.failure.detail};
  }
  if (outcome.status !== 0) {
    return {
      kind: 'failed',
      detail:
        outcome.status === NOT_A_FILE
          ? `${file} is not a file`
          : `settings file not read (exit ${String(outcome.status)})`,
    };
  }
  return lines[0] === MARKED
    ? {kind: 'marked'}
    : {
        kind: 'read',
        text: Buffer.from(lines.join(''), 'base64').toString('utf8'),
      };
}

/** Creates the marker beside the file, empty. */
async function markFolder(
  channel: HostChannel,
  marker: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const outcome = await channel.runScript(
    {
      script: [
        'umask 022',
        `mkdir -p ${posixQuote(marker.slice(0, marker.lastIndexOf('/')))}`,
        `: > ${posixQuote(marker)}`,
      ].join(' && '),
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    () => undefined,
  );
  if (outcome.kind === 'failed') {
    return {kind: 'failed', detail: outcome.failure.detail};
  }
  return outcome.status === 0
    ? {kind: 'written'}
    : {
        kind: 'failed',
        detail: `settings marker not created (exit ${String(outcome.status)})`,
      };
}

/** Writes the text beside the file and moves it over, as the channel's user. */
async function writeSettingsFile(
  channel: HostChannel,
  file: string,
  text: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const written = await writeHostFile(
    channel,
    file,
    text,
    SETTINGS_FILE_MODE,
    cancellation,
  );
  if (written.kind !== 'refused') {
    return written;
  }
  return {
    kind: 'failed',
    detail: `settings file not written (exit ${String(written.status)})`,
  };
}

/**
 * Sets `settings` in the machine settings file under `dataFolder` once for that folder: a folder whose marker is there
 * is left as it is; otherwise the file is read (a missing one is empty), written when its text changes, and then the
 * marker is created. A failure creates no marker, so the next connect tries again.
 */
export async function writeMachineSettings(
  channel: HostChannel,
  dataFolder: string,
  settings: MachineSettings,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const file = settingsFileOf(dataFolder);
  const marker = markerOf(dataFolder);
  const current = await readSettingsFile(channel, file, marker, cancellation);
  if (current.kind !== 'read') {
    return current.kind === 'marked' ? {kind: 'unchanged'} : current;
  }
  const text = machineSettingsText(current.text, settings);
  if (text !== current.text) {
    const written = await writeSettingsFile(channel, file, text, cancellation);
    if (written.kind === 'failed') {
      return written;
    }
  }
  const marked = await markFolder(channel, marker, cancellation);
  return marked.kind === 'failed' || text !== current.text
    ? marked
    : {kind: 'unchanged'};
}
