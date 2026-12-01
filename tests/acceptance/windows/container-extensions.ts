/**
 * @fileoverview What the rows that read a container's extensions share: the folders the server installed there.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {entriesForWait} from './folder-listing.ts';
import {editorProduct} from './harness.ts';

const execFileAsync = promisify(execFile);

/**
 * The folders of the extensions installed in container `containerId` for the remote user; none while the folder is
 * missing. A failure to read the editor's product is thrown, and one of the listing itself is thrown carrying `notYet`, so
 * that a wait keeps polling through it and names the last one when it ends: neither is taken for an empty folder.
 */
export async function installedIn(containerId: string): Promise<string[]> {
  const dataFolder = editorProduct().serverDataFolderName;
  return entriesForWait(() =>
    execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      `ls "$(cd; pwd)/${dataFolder}/extensions"`,
    ]),
  );
}
