/**
 * @fileoverview The record of a server that needed the licence dialog, kept with the installed server in
 * the distro: a file in the server's install folder (the `server.installDir` fact), so every later start of it, on any client, passes the licence switch,
 * and a server that is removed takes its record with it.
 */

import type {HostChannel} from 'lib-host';

/** What the distro holds of a server's record. */
export type LicenceRecord = 'present' | 'absent' | 'unreadable';

/** The file name of the record in the server's folder. */
const RECORD_FILE = 'licence-accepted';

/** The place of the record of the server installed in `installDir`, the folder lib-server reports as `server.installDir`. */
function recordPathOf(installDir: string): string {
  return `${installDir}/${RECORD_FILE}`;
}

/** The script that tells what `$RECORD` is: one word on its output. */
const READ_SCRIPT = [
  'if [ -f "$RECORD" ]; then',
  '  if [ -r "$RECORD" ]; then echo present; else echo unreadable; fi',
  'else',
  '  echo absent',
  'fi',
].join('\n');

/** The script that makes `$RECORD`, and its folder when the server's is there. */
const WRITE_SCRIPT = ': > "$RECORD"';

/** What a write says when the server's install folder is not known: the record would land at the distro's root. */
const NO_FOLDER_LINE =
  'the licence record was not written: the server reported no install folder';

/** What the channel needs of the distro. */
type RecordChannel = Pick<HostChannel, 'runScript'>;

/** Whether the record in `installDir` is `present`; with no install folder (`''`) there is none, and nothing runs, `absent`, or neither: a failed run or an unreadable file is `unreadable`. */
export async function readLicenceRecord(
  channel: RecordChannel,
  installDir: string,
  cancellation: AbortSignal,
): Promise<LicenceRecord> {
  if (installDir === '') {
    return 'absent';
  }
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: READ_SCRIPT,
      interpreter: 'posixShell',
      environment: {RECORD: recordPathOf(installDir)},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => {
      lines.push(line);
    },
  );
  if (outcome.kind !== 'exited' || outcome.status !== 0) {
    return 'unreadable';
  }
  const word = lines.at(-1);
  return word === 'present' || word === 'absent' ? word : 'unreadable';
}

/** Makes the record in `installDir`. A failed write is told to `logLine` and never thrown: the licence is asked again. */
export async function writeLicenceRecord(
  channel: RecordChannel,
  installDir: string,
  logLine: (line: string) => void,
  cancellation: AbortSignal,
): Promise<void> {
  if (installDir === '') {
    logLine(NO_FOLDER_LINE);
    return;
  }
  const outcome = await channel.runScript(
    {
      script: WRITE_SCRIPT,
      interpreter: 'posixShell',
      environment: {RECORD: recordPathOf(installDir)},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    () => undefined,
  );
  if (outcome.kind === 'failed') {
    logLine(
      `the licence record ${recordPathOf(installDir)} was not written (${outcome.failure.kind}: ${outcome.failure.detail})`,
    );
  } else if (outcome.status !== 0) {
    logLine(
      `the licence record ${recordPathOf(installDir)} was not written (the script ended with ${String(outcome.status)})`,
    );
  }
}
