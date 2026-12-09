/**
 * @fileoverview The folders of the SSH host's home that the rows of this suite open windows on.
 */

import {onHost} from '../windows/harness.ts';

/** Makes the folder `name` of the host's home with the configuration `text`, or none, and gives its path on the host. */
export async function hostFolder(name: string, text?: string): Promise<string> {
  const folder = `/home/harness/${name}`;
  await onHost('rm', '-rf', folder);
  await onHost('mkdir', '-p', `${folder}/.devcontainer`);
  if (text !== undefined) {
    await onHost(
      'sh',
      '-c',
      `printf '%s' '${text}' > ${folder}/.devcontainer/devcontainer.json`,
    );
  }
  return folder;
}
