/**
 * @fileoverview Writing a whole text file on a host through its channel: beside the file first, then moved over it, so
 * a reader never sees a part of it.
 */

import {type HostChannel, posixQuote} from 'lib-host';

/** How a write ended: written, the script failed to run, or it ran and gave a failing status. */
export type HostFileWrite =
  | {kind: 'written'}
  | {kind: 'failed'; detail: string}
  | {kind: 'refused'; status: number | undefined; diagnostic?: string};

/**
 * Writes `text` to `file` as the channel's user, creating its folder. With a `mode`, the file is created under umask
 * 022 and given that mode before it's moved into place.
 */
export async function writeHostFile(
  channel: HostChannel,
  file: string,
  text: string,
  mode: string | undefined,
  cancellation: AbortSignal,
): Promise<HostFileWrite> {
  const part = posixQuote(`${file}.part`);
  const folder = posixQuote(file.slice(0, file.lastIndexOf('/')));
  const started = new Date().toISOString();
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: [
        'set -ex',
        `diag() { code=$?; if [ $code -ne 0 ]; then echo "diag exit=$code"; id; df -k ${folder}; ls -ld ${folder}; ls -l ${folder}; fi; }`,
        'trap diag EXIT',
        ...(mode === undefined ? [] : ['umask 022']),
        `mkdir -p ${posixQuote(file.slice(0, file.lastIndexOf('/')))}`,
        `if [ -e ${posixQuote(file)} ] && [ ! -f ${posixQuote(file)} ]; then exit 3; fi`,
        `cat > ${part}`,
        ...(mode === undefined ? [] : [`chmod ${mode} ${part}`]),
        `mv -f ${part} ${posixQuote(file)}`,
      ].join('\n'),
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text},
      cancellation,
    },
    line => {
      lines.push(line);
    },
  );
  const ended = new Date().toISOString();
  if (outcome.kind === 'failed') {
    return {kind: 'failed', detail: outcome.failure.detail};
  }
  return outcome.status === 0
    ? {kind: 'written'}
    : {
        kind: 'refused',
        status: outcome.status,
        diagnostic: JSON.stringify({started, ended, lines}),
      };
}
