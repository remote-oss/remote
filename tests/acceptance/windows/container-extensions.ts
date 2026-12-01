/**
 * @fileoverview What the rows that read a container's extensions share: the folders the server installed there.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {entriesOrNone} from './folder-listing.ts';
import {editorProduct} from './harness.ts';

const execFileAsync = promisify(execFile);

/**
 * The folders of the extensions installed in container `containerId` for the remote user; none while the folder is
 * missing. A failure to read the editor's product or to run the listing is thrown, not taken for an empty folder.
 */
export async function installedIn(containerId: string): Promise<string[]> {
  const dataFolder = editorProduct().serverDataFolderName;
  return entriesOrNone(() =>
    execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      `ls "$(cd; pwd)/${dataFolder}/extensions"`,
    ]),
  );
}
