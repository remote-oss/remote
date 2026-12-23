/**
 * @fileoverview What the rows of F-1004 share: the host's throwaway GnuPG home with one key and its agent, which the
 * editor of the launch reaches through its own `GNUPGHOME`, and folders whose containers have, or lack, GnuPG.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {attachedWindowOpening} from '../windows/attach-support.ts';
import {dockerWrapper} from '../windows/dev-containers-view.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  devContainerFolder,
  openWindowNames,
  variable,
} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The host's GnuPG home of the run: the `GNUPGHOME` of the launch's editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'gnupg');
}

/** Runs the host's `gpg` with `parameters` in the run's home and gives its standard output. */
async function hostGpg(parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('gpg', ['--batch', ...parameters], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
  return stdout;
}

/** Makes the run's home mode 0700 with one key that has no passphrase, starts its agent, and gives the key's fingerprint. */
export async function hostKey(): Promise<string> {
  mkdirSync(hostHome(), {recursive: true, mode: 0o700});
  await hostGpg([
    '--passphrase',
    '',
    '--quick-generate-key',
    'Dev Containers Row <c5719@example.invalid>',
    'default',
    'default',
    'never',
  ]);
  await execFileAsync('gpgconf', ['--launch', 'gpg-agent'], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
  const colons = await hostColons();
  const fingerprint = colons
    .split('\n')
    .find(line => line.startsWith('fpr:'))
    ?.split(':')[9];
  if (fingerprint === undefined) {
    throw new Error('the host key has no fingerprint');
  }
  return fingerprint;
}

/** The host's keys as `gpg --with-colons --list-keys` lists them. */
export function hostColons(): Promise<string> {
  return hostGpg(['--with-colons', '--list-keys']);
}

/** The validity field of the first `pub` line of `gpg --with-colons` output `colons`. */
export function validityOf(colons: string): string | undefined {
  return colons
    .split('\n')
    .find(line => line.startsWith('pub:'))
    ?.split(':')[1];
}

/** Stops the agent of the run's home. */
export async function stopHostAgent(): Promise<void> {
  await execFileAsync('gpgconf', ['--kill', 'gpg-agent'], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
}

/**
 * The folder `<run>/<name>` whose container is the run's image with `lines` after its `FROM`, and the remote user root;
 * `configuration` is merged over its own.
 */
export function gpgFolder(
  name: string,
  lines: string,
  configuration: Readonly<Record<string, unknown>> = {},
): string {
  const folder = devContainerFolder(name, {
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
    remoteUser: 'root',
    ...configuration,
  });
  writeFileSync(
    path.join(folder, '.devcontainer', 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n${lines}\n`,
  );
  return folder;
}

/** The lines that give an image GnuPG. */
export const WITH_GNUPG = 'RUN apk add --no-cache --upgrade gnupg';

/** What `docker inspect --format <format>` prints for `subject`. */
export async function inspected(
  format: string,
  subject: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    format,
    subject,
  ]);
  return stdout.trim();
}

/**
 * Attaches a new window to the running container `containerId` from the launch's own window, with the attach picker
 * listing that container alone, and gives the new window's name once it is connected. The picker's setting is left set:
 * {@link unlistedAttach} resets it.
 */
export async function attachedTo(containerId: string): Promise<string> {
  const name = (await inspected('{{.Name}}', containerId)).replace(/^\//u, '');
  await setUserSetting(
    'dev.containers.dockerPath',
    dockerWrapper(
      'c5719-listing',
      `if [ "$1" = ps ]; then shift; exec docker ps --filter id=${containerId} "$@"; fi`,
    ),
  );
  return attachedWindowOpening(name, openWindowNames());
}

/** Gives the attach picker back its own listing. */
export function unlistedAttach(): Promise<void> {
  return setUserSetting('dev.containers.dockerPath', undefined);
}
