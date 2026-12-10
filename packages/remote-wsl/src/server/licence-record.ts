/**
 * @fileoverview The record of a server that needed the licence dialog, kept with the installed server in
 * the distro: a file in the server's own folder, so every later start of it, on any client, passes the licence switch,
 * and a server that is removed takes its record with it.
 */

import {serverDataFolderNameOrDefault, type ProductProfile} from 'lib-product';
import type {HostChannel} from 'lib-host';

/** What the distro holds of a server's record. */
export type LicenceRecord = 'present' | 'absent' | 'unreadable';

/** The file name of the record in the server's folder. */
const RECORD_FILE = 'licence-accepted';

/** The place of the record of the server of `commit`: `<home>/<serverDataFolderName>/bin/<commit>/licence-accepted`. */
export function licenceRecordPathOf(
  home: string,
  profile: Pick<ProductProfile, 'serverDataFolderName' | 'applicationName'>,
  commit: string,
): string {
  return `${home}/${serverDataFolderNameOrDefault(profile)}/bin/${commit}/${RECORD_FILE}`;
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

/** What the channel needs of the distro. */
type RecordChannel = Pick<HostChannel, 'runScript'>;

/** Whether the record at `path` is `present`, `absent`, or neither: a failed run or an unreadable file is `unreadable`. */
export async function readLicenceRecord(
  channel: RecordChannel,
  path: string,
  cancellation: AbortSignal,
): Promise<LicenceRecord> {
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: READ_SCRIPT,
      interpreter: 'posixShell',
      environment: {RECORD: path},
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

/** Makes the record at `path`. A failed write is told to `logLine` and never thrown: the licence is asked again. */
export async function writeLicenceRecord(
  channel: RecordChannel,
  path: string,
  logLine: (line: string) => void,
  cancellation: AbortSignal,
): Promise<void> {
  const outcome = await channel.runScript(
    {
      script: WRITE_SCRIPT,
      interpreter: 'posixShell',
      environment: {RECORD: path},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    () => undefined,
  );
  if (outcome.kind === 'failed') {
    logLine(
      `the licence record ${path} was not written (${outcome.failure.kind}: ${outcome.failure.detail})`,
    );
  } else if (outcome.status !== 0) {
    logLine(
      `the licence record ${path} was not written (the script ended with ${String(outcome.status)})`,
    );
  }
}
