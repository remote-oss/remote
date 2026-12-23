/**
 * @fileoverview What the rows of F-1004 share: the host's throwaway GnuPG home with one key and its agent, which the
 * editor of the launch reaches through its own `GNUPGHOME`, and folders whose containers have, or lack, GnuPG.
 */

import {execFile} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {attachedWindowOpening} from '../windows/attach-support.ts';
import {dockerWrapper} from '../windows/dev-containers-view.ts';
import {removeContainers, setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  openWindowNames,
  runLabelArguments,
  variable,
} from '../windows/harness.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  askedFileOf,
  releasedPinentry,
  unreleasedPinentry,
  writtenPinentry,
} from '../windows/pinentry-stand-in.ts';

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
async function hostGpg(parameters: string[], input = ''): Promise<string> {
  const running = execFileAsync('gpg', ['--batch', ...parameters], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
  running.child.stdin?.end(input);
  return (await running).stdout;
}

/** The fingerprint of each primary key of `gpg --with-colons` output `colons`: the `fpr` line that follows each `pub` line, not those of its subkeys. */
export function primaryFingerprints(colons: string): string[] {
  const lines = colons.split('\n');
  return lines.flatMap((line, index) =>
    line.startsWith('pub:')
      ? [
          lines
            .slice(index + 1)
            .find(next => next.startsWith('fpr:'))
            ?.split(':')[9] ?? '',
        ]
      : [],
  );
}

/** The fingerprint of the first primary key of `colons`. */
function fingerprintOf(colons: string): string {
  const [fingerprint] = primaryFingerprints(colons);
  if (fingerprint === undefined) {
    throw new Error('the host key has no fingerprint');
  }
  return fingerprint;
}

/** Adds to the run's home a key of `userName` protected by `passphrase` (none for an empty one), and gives its fingerprint. */
export async function hostKeyOf(
  userName: string,
  passphrase: string,
): Promise<string> {
  mkdirSync(hostHome(), {recursive: true, mode: 0o700});
  await hostGpg([
    '--pinentry-mode',
    'loopback',
    '--passphrase',
    passphrase,
    '--quick-generate-key',
    userName,
    'default',
    'default',
    'never',
  ]);
  const colons = await hostGpg([
    '--with-colons',
    '--fingerprint',
    `=${userName}`,
  ]);
  return fingerprintOf(colons);
}

/** Removes the key `fingerprint`, with its secret key, from the run's home. */
export async function removedHostKey(fingerprint: string): Promise<void> {
  await hostGpg(['--yes', '--delete-secret-and-public-key', fingerprint]);
}

/** Writes the host agent's configuration: the pinentry stand-in, and loopback pinentry allowed or not, stated in the file. */
function writeAgentConf(allowLoopback: boolean): void {
  writeFileSync(
    path.join(hostHome(), 'gpg-agent.conf'),
    [
      `pinentry-program ${writtenPinentry(variable('HARNESS_RUN_FOLDER'))}`,
      allowLoopback ? 'allow-loopback-pinentry' : 'no-allow-loopback-pinentry',
      '',
    ].join('\n'),
  );
}

/** Sets the host agent's loopback pinentry setting in its configuration and makes the running agent read it. */
export async function hostLoopbackAllowed(allowed: boolean): Promise<void> {
  writeAgentConf(allowed);
  await execFileAsync('gpgconf', ['--reload', 'gpg-agent'], {
    env: {...process.env, GNUPGHOME: hostHome()},
  });
}

/** Sets the owner trust of the host key `fingerprint` to `level` (5 is full trust). */
export async function hostOwnertrustSet(
  fingerprint: string,
  level: number,
): Promise<void> {
  await hostGpg(['--import-ownertrust'], `${fingerprint}:${String(level)}:\n`);
}

/** The lines of `gpg --export-ownertrust` of the host's home, with the comment lines that carry a date left out. */
export async function hostOwnertrust(): Promise<string[]> {
  return ownertrustLines(await hostGpg(['--export-ownertrust']));
}

/** The lines of `gpg --export-ownertrust` output `text` that are not comments. */
export function ownertrustLines(text: string): string[] {
  return text.split('\n').filter(line => line !== '' && !line.startsWith('#'));
}

/**
 * Makes the run's home mode 0700 with one key that has no passphrase, starts its agent, and gives the key's
 * fingerprint. With `keyboxd` the home's `common.conf` has `use-keyboxd` before the first key, which puts its GnuPG in
 * keyboxd mode, and its keyboxd is started too.
 */
export async function hostKey(keyboxd = false): Promise<string> {
  mkdirSync(hostHome(), {recursive: true, mode: 0o700});
  writeAgentConf(true);
  if (keyboxd) {
    writeFileSync(path.join(hostHome(), 'common.conf'), 'use-keyboxd\n');
  }
  const fingerprint = await hostKeyOf(
    'Dev Containers Row <c5719@example.invalid>',
    '',
  );
  for (const program of keyboxd ? ['gpg-agent', 'keyboxd'] : ['gpg-agent']) {
    await execFileAsync('gpgconf', ['--launch', program], {
      env: {...process.env, GNUPGHOME: hostHome()},
    });
  }
  return fingerprint;
}

/** The sha256 sum of the host's keybox file. */
export function hostKeyboxSum(): Promise<string> {
  return execFileAsync('sha256sum', [
    path.join(hostHome(), 'pubring.kbx'),
  ]).then(({stdout}) => stdout.split(' ')[0] ?? '');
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

/** Forgets what the pinentry stand-in was asked, so that a row reads what its own attempt asks. */
export function clearedAsked(): void {
  rmSync(askedFileOf(variable('HARNESS_RUN_FOLDER')), {force: true});
  unreleasedPinentry(variable('HARNESS_RUN_FOLDER'));
}

/** What the pinentry stand-in wrote when the host agent asked it for a passphrase, or nothing. */
export function askedOfPinentry(): string {
  const file = askedFileOf(variable('HARNESS_RUN_FOLDER'));
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** Lets the pinentry stand-in that waits for a passphrase end, so that the host agent that asked it is free again. */
export function releasedAsked(): void {
  releasedPinentry(variable('HARNESS_RUN_FOLDER'));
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

/** The path of the extra socket of the host agent that `gpgconf` names for the run's home, which exists or not. */
export async function hostExtraSocket(): Promise<string> {
  const {stdout} = await execFileAsync(
    'gpgconf',
    ['--list-dirs', 'agent-extra-socket'],
    {env: {...process.env, GNUPGHOME: hostHome()}},
  );
  return stdout.trim();
}

/**
 * Runs `rows` with the host's agent stopped and the run's GnuPG home moved aside, so that the home does not exist at
 * all, and puts both back after: the home as it was, the agent not running.
 */
export async function withoutHostHome<Result>(
  rows: () => Promise<Result>,
): Promise<Result> {
  const aside = `${hostHome()}.aside`;
  await stopHostAgent();
  rmSync(aside, {recursive: true, force: true});
  renameSync(hostHome(), aside);
  try {
    return await rows();
  } finally {
    rmSync(hostHome(), {recursive: true, force: true});
    renameSync(aside, hostHome());
  }
}

/**
 * A running container with GnuPG that no `devcontainer.json` belongs to, named `name`, from the run's image: its
 * labels are the run's, so that a run's clean-up finds it. Its id.
 */
export async function plainContainer(name: string): Promise<string> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  writeFileSync(
    path.join(folder, 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n${WITH_GNUPG}\n`,
  );
  await execFileAsync('docker', ['build', '-t', `${name}-image`, folder]);
  const {stdout} = await execFileAsync('docker', [
    'run',
    '-d',
    '--name',
    name,
    ...runLabelArguments(),
    `${name}-image`,
    'tail',
    '-f',
    '/dev/null',
  ]);
  return stdout.trim();
}

/** Removes the container `name` that {@link plainContainer} made, and its image. */
export async function removedPlainContainer(name: string): Promise<void> {
  await execFileAsync('docker', ['rm', '-f', name]).catch(() => undefined);
  await execFileAsync('docker', ['rmi', '-f', `${name}-image`]).catch(
    () => undefined,
  );
}
