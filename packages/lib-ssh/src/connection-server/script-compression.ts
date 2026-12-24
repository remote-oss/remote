/**
 * @fileoverview A script sent gzip-compressed: the host decodes it into the same text before `sh -c` runs it. The
 * session's commands travel through a terminal at about 45 KB/s on Windows, so the bytes of a long script are the
 * time of a step.
 */

import {gzipSync} from 'node:zlib';
import {UNDECODED_SCRIPT_STATUS} from 'lib-host';
import {base64Lines} from '../process/remote-program.ts';

/** The gzip header's byte for the operating system, which zlib sets by the platform it runs on. */
const HEADER_SYSTEM_BYTE = 9;

/** The system byte every compressed script carries, whatever platform compressed it: Unix. */
const UNIX_SYSTEM = 3;

/** The shell variable that holds the decoded script while its run is on the session. */
export const SCRIPT_VARIABLE = 'REMOTE_OSS_SCRIPT';

/**
 * The gzip of `script` as base64 lines. The level is fixed and the header has no name and no time, so the same text
 * always gives the same lines on every platform.
 */
export function compressedLines(script: string): string[] {
  const packed = gzipSync(Buffer.from(script, 'utf8'), {level: 9});
  packed[HEADER_SYSTEM_BYTE] = UNIX_SYSTEM;
  return base64Lines(packed.toString('base64'));
}

/**
 * The command that sets {@link SCRIPT_VARIABLE} to the exact text of the script the lines hold, ending with its line
 * break: a sentinel letter after the text keeps the command substitution from dropping the trailing line breaks, and
 * is taken off again. The sentinel is printed only when the pipeline's last stage, `gzip`, succeeded, which it does not
 * for a host that lacks `base64` (it gets no input), for a text with a changed character or one cut short: the
 * variable is then emptied, and not left with half a script. It is one command over several lines, as the plain script
 * is one quoted word over several lines, so that no line is longer than a terminal accepts.
 */
export function decodingCommand(script: string): string {
  const lines = compressedLines(script);
  return `${SCRIPT_VARIABLE}=$(printf '%s' '${lines.join('\n')}' | base64 -d | gzip -dc && echo x) &&\n${SCRIPT_VARIABLE}=\${${SCRIPT_VARIABLE}%x} || ${SCRIPT_VARIABLE}=`;
}

/** The word that is the decoded script, for `sh -c`: a script that did not decode runs nothing and ends with a status. */
export const DECODED_SCRIPT_WORD = `"\${${SCRIPT_VARIABLE}:-exit ${String(UNDECODED_SCRIPT_STATUS)}}"`;

/** The command that drops the variable once the run's end has been printed. */
export const FORGETTING_COMMAND = `unset ${SCRIPT_VARIABLE}`;
