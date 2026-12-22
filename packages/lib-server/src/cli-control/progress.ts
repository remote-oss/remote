/**
 * @fileoverview What the editor command-line program's `serverlog` lines mean for the install progress: the line
 * that starts it, the percentage, and the lines after which it stays at 100 %. And where the program keeps a server,
 * which tells before a `serve` whether it has one to fetch.
 */

import type {TransferPhase} from '../transfer/transfer.ts';

/** What a `serverlog` line changes in the install progress. */
export type S045Event =
  {kind: 'show'} | {kind: 'percent'; value: number} | {kind: 'hold'};

const DOWNLOAD_START = /^Downloading .+ server -> /;
const DOWNLOAD_PERCENT = /^server download progress: \d+\/\d+ \((\d+)%\)/;
const HOLD_LINES: readonly RegExp[] = [
  /^server inflate progress: /,
  /^Server integrity verified/,
  /^Server setup complete/,
  /^Starting server\.\.\./,
];

/** The event of one `serverlog` line, or nothing for a line that changes nothing. */
export function s045EventOf(line: {
  text: string;
  level: number;
}): S045Event | undefined {
  const {text} = line;
  if (DOWNLOAD_START.test(text)) {
    return {kind: 'show'};
  }
  const percent = DOWNLOAD_PERCENT.exec(text)?.[1];
  if (percent !== undefined) {
    return {kind: 'percent', value: Number(percent)};
  }
  return HOLD_LINES.some(pattern => pattern.test(text))
    ? {kind: 'hold'}
    : undefined;
}

/** The event of each stage of our own transfer that has no percentage of its own. */
const PHASE_EVENTS: Readonly<
  Record<Exclude<TransferPhase['kind'], 'progress'>, S045Event>
> = {
  downloading: {kind: 'show'},
  downloadingLocally: {kind: 'show'},
  copying: {kind: 'hold'},
  installing: {kind: 'hold'},
};

/**
 * The event of one stage of our own transfer: the download shows the progress, its percentage moves it, and the copy,
 * the install and the unpack keep it at 100 %. Every stage of the transfer has an event.
 */
export function s045EventOfPhase(phase: TransferPhase): S045Event {
  if (phase.kind !== 'progress') {
    return PHASE_EVENTS[phase.kind];
  }
  return phase.step === 'download'
    ? {kind: 'percent', value: phase.percent}
    : {kind: 'hold'};
}

const AGENT_HOST_START = /^\[[^\]]*\] info Downloading server ([0-9a-f]{40})$/;
const AGENT_HOST_PERCENT =
  /^\[[^\]]*\] trace Downloading server: \d+\/\d+ \((\d+)%\)$/;

/**
 * The event of one line of the agent host supervisor's log, which downloads the server before the first `serve` on a
 * host that has none: the line that starts the download of `commit`, and the lines that count its bytes. A line of
 * another commit or another format changes nothing.
 */
export function s045EventOfAgentHostLine(
  text: string,
  commit: string,
): S045Event | undefined {
  const started = AGENT_HOST_START.exec(text)?.[1];
  if (started !== undefined) {
    return started === commit ? {kind: 'show'} : undefined;
  }
  const percent = AGENT_HOST_PERCENT.exec(text)?.[1];
  return percent === undefined
    ? undefined
    : {kind: 'percent', value: Number(percent)};
}

/** The name of the supervisor's log under the program's data folder, for a `serve` naming `quality`. */
export function agentHostLogOf(cliDataFolder: string, quality: string): string {
  return `${cliDataFolder}/agent-host-${quality}.log`;
}

/** The folder name of each quality the program reads from a `serve` by name; it reads any other as insiders. */
const QUALITY_FOLDERS: Readonly<Record<string, string>> = {
  stable: 'Stable',
  exploration: 'Exploration',
};

/**
 * The folder in which the program, with its data folder `cliDataFolder`, keeps the server of `commit` that a `serve`
 * naming `quality` uses: `servers/<Quality>-<commit>`.
 */
export function cliServerFolderOf(
  cliDataFolder: string,
  quality: string,
  commit: string,
): string {
  return `${cliDataFolder}/servers/${QUALITY_FOLDERS[quality] ?? 'Insiders'}-${commit}`;
}
