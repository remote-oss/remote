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
import {removeContainers, setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  openWindowNames,
  variable,
} from '../windows/harness.ts';
import {containerOf, inContainer, reopened} from './support.ts';

const execFileAsync = promisify(execFile);

/** The folder of the run that is the host's GnuPG home, which is the `GNUPGHOME` of the launch's editor. */
let homeFolder = 'gnupg';

/** Takes the folder `folder` of the run as the host's GnuPG home, for the launch that sets it as the editor's. */
export function useHostHome(folder: string): void {
  homeFolder = folder;
}

/** The host's GnuPG home of the run: the `GNUPGHOME` of the launch's editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), homeFolder);
}

/** Runs the host's `gpg` with `parameters` in the run's home and gives its standard output. */
async function hostGpg(parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('gpg', ['--batch', ...parameters], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
  return stdout;
}

/** Adds a key that has no passphrase for `userId` to the run's home, and gives its fingerprint. */
export async function addHostKey(userId: string): Promise<string> {
  const before = new Set(fingerprintsOf(await hostColons()));
  await hostGpg([
    '--passphrase',
    '',
    '--quick-generate-key',
    userId,
    'default',
    'default',
    'never',
  ]);
  const added = fingerprintsOf(await hostColons()).find(
    fingerprint => !before.has(fingerprint),
  );
  if (added === undefined) {
    throw new Error(`the host key of ${userId} has no fingerprint`);
  }
  return added;
}

/** The fingerprints of the primary keys and the subkeys that `gpg --with-colons --list-keys` output `colons` lists. */
function fingerprintsOf(colons: string): string[] {
  return colons
    .split('\n')
    .filter(line => line.startsWith('fpr:'))
    .map(line => line.split(':')[9] ?? '');
}

/**
 * Makes the run's home mode 0700 with one key that has no passphrase, starts its agent, and gives the key's
 * fingerprint. With `keyboxd` the home's `common.conf` has `use-keyboxd` before the first key, which puts its GnuPG in
 * keyboxd mode, and its keyboxd is started too.
 */
export async function hostKey(keyboxd = false): Promise<string> {
  mkdirSync(hostHome(), {recursive: true, mode: 0o700});
  if (keyboxd) {
    writeFileSync(path.join(hostHome(), 'common.conf'), 'use-keyboxd\n');
  }
  const fingerprint = await addHostKey(
    'Dev Containers Row <c5719@example.invalid>',
  );
  for (const program of keyboxd ? ['gpg-agent', 'keyboxd'] : ['gpg-agent']) {
    await execFileAsync('gpgconf', ['--launch', program], {
      env: {...process.env, GNUPGHOME: hostHome()},
    });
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

/** Stops the keyboxd of the run's home, as it is when no one has used it for a while; the next use starts it. */
export async function stopHostKeyboxd(): Promise<void> {
  await execFileAsync('gpgconf', ['--kill', 'keyboxd'], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
}

/** Stops the agent of the run's home, and its keyboxd. */
export async function stopHostAgent(): Promise<void> {
  await execFileAsync('gpgconf', ['--kill', 'gpg-agent'], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
  await stopHostKeyboxd().catch(() => undefined);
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

/** The lines that give an image GnuPG and its keyboxd program, the way an image that is set up for keyboxd has them. */
export const WITH_KEYBOXD_GNUPG =
  'RUN apk add --no-cache --upgrade gnupg gnupg-keyboxd';

/** The lines of an image that bakes a `common.conf` for keyboxd, with a line of its own that the extension's would lack, into root's home. */
export const BAKED_COMMON_CONF =
  "RUN mkdir -m 700 /root/.gnupg && printf 'use-keyboxd\\n# baked by the image\\n' > /root/.gnupg/common.conf";

/** The `common.conf` that {@link BAKED_COMMON_CONF} bakes. */
export const BAKED_COMMON_CONF_TEXT = 'use-keyboxd\n# baked by the image\n';

/** Opens `folder`, reopens it in its container and runs `rows` with the container and window names; the window is closed after. */
export async function withContainer(
  folder: string,
  rows: (containerId: string, windowName: string) => Promise<void>,
): Promise<void> {
  let name = '';
  try {
    name = await reopened(folder);
    await rows(await containerOf(folder), name);
  } finally {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder).catch(() => undefined);
  }
}

/** How many keyboxd processes run in container `containerId`, as root sees them. */
export function keyboxdProcesses(containerId: string): Promise<string> {
  return inContainer(containerId, 'root', 'ps | grep -c "[k]eyboxd" || true');
}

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
