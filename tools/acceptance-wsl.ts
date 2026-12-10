/**
 * @fileoverview The `wsl` launch's WSL distros on a Windows client. The job's installed `Ubuntu-24.04` (WSL 2, the
 * default) is used as it is. The run imports four distros of its own, named after the run so they never meet a user's
 * distro: a pinned Alpine minirootfs and a pinned Ubuntu 24.04 root filesystem, each at WSL 2 and at WSL 1, the Ubuntu
 * two with a user who is not root as their default. It unregisters them when it ends; the clean-up unregisters the
 * run's own that a killed run left.
 */

import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {checked, type CommandRunner} from './command-runner.ts';

/** A file the run downloads, pinned by its digest. */
export interface PinnedFile {
  readonly url: string;
  readonly sha256: string;
}

/** The minirootfs the run imports, as #2348's probe 43155251398 fetched and measured it. */
export const MINIROOTFS: PinnedFile = {
  url: 'https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/x86_64/alpine-minirootfs-3.24.4-x86_64.tar.gz',
  sha256: 'cdaa38cb8de3537967ee5b6c9b6cd00cc962da2b018e6eea48696bb274923012',
};

/**
 * Ubuntu 24.04's official WSL root filesystem, the dated release 20240423, by the digest its SHA256SUMS gives (athena
 * on #5231). Its `/etc/wsl.conf` holds only `[boot] systemd=true`, and it has no user of uid 1000; but its cloud-init,
 * which a WSL 2 distro's systemd starts on its first boot, makes the image's default user `ubuntu` with uid 1000 (run
 * 48426933459).
 */
export const UBUNTU_ROOTFS: PinnedFile = {
  url: 'https://cloud-images.ubuntu.com/wsl/releases/24.04/20240423/ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz',
  sha256: '2a790896740b14d637dbdc583cce1ba081ac53b9e9cdb46dc09a2f73abbd9934',
};

/** The files the run's own distros are imported from. */
export interface RunRootFiles {
  readonly alpine: PinnedFile;
  readonly ubuntu: PinnedFile;
}

/** The user the run's Ubuntu distros start as: uid 1000, the default by their `/etc/wsl.conf`. */
const WSL_USER = 'wsluser';

/** The file whose presence keeps cloud-init from starting on the distro's later boots. */
const CLOUD_INIT_OFF = '/etc/cloud/cloud-init.disabled';

/**
 * Run as root in an imported Ubuntu distro once cloud-init is off: removes the user of uid 1000 if the first boot's
 * cloud-init made one, makes {@link WSL_USER} with uid 1000 and a home folder, and names it the default.
 */
const WSL_USER_SCRIPT = `for u in $(getent passwd 1000 | cut -d: -f1); do userdel -r $u || exit 1; done && useradd --create-home --uid 1000 --shell /bin/bash ${WSL_USER} && printf '\\n[user]\\ndefault=${WSL_USER}\\n' >> /etc/wsl.conf`;

/** The distro the Windows job installs: WSL 2, and the default. */
const INSTALLED_DISTRO = 'Ubuntu-24.04';

/** The start of every distro a run imports, which the clean-up sweeps. */
const RUN_DISTRO_PREFIX = 'acceptance-';

/**
 * The distros the `wsl` launch's rows use, by role, and the default user of the Ubuntu two; the rows read them from
 * HARNESS_WSL_DISTROS.
 */
export interface WslDistros {
  readonly installed: string;
  readonly wsl2: string;
  readonly wsl1: string;
  readonly ubuntu2: string;
  readonly ubuntu1: string;
  readonly user: string;
}

/** The run's distros, and the step that unregisters the ones it imported. */
export interface RunWslDistros {
  readonly distros: WslDistros;
  unregister(): Promise<void>;
}

/** One line of `wsl.exe -l -v`: the distro's name, its WSL version and whether it is the default. */
export interface ListedDistro {
  readonly name: string;
  readonly version: string;
  readonly isDefault: boolean;
}

/** The distros of run `runId`: the installed one and the run's own four, and the Ubuntu two's user. */
export function runDistros(runId: string): WslDistros {
  return {
    installed: INSTALLED_DISTRO,
    wsl2: `${RUN_DISTRO_PREFIX}${runId}-wsl2`,
    wsl1: `${RUN_DISTRO_PREFIX}${runId}-wsl1`,
    ubuntu2: `${RUN_DISTRO_PREFIX}${runId}-ubuntu2`,
    ubuntu1: `${RUN_DISTRO_PREFIX}${runId}-ubuntu1`,
    user: WSL_USER,
  };
}

/**
 * wsl.exe's own output as plain text. It writes UTF-16LE with no byte-order mark unless WSL_UTF8 is 1, and its lines
 * end in CR LF; read as UTF-8, a UTF-16LE text keeps a NUL after each ASCII character, so the NULs, a byte-order mark
 * and the CRs are dropped either way.
 */
export function wslText(output: string): string {
  return output
    .replaceAll('\u0000', '')
    .replaceAll('\uFEFF', '')
    .replaceAll('\r', '');
}

/** The distros `wsl.exe -l -v` lists, from its text after `wslText`; the header and blank lines are skipped. */
export function listedDistros(text: string): ListedDistro[] {
  return text
    .split('\n')
    .slice(1)
    .map(line => line.trim())
    .filter(line => line !== '')
    .map(line => {
      const isDefault = line.startsWith('*');
      const [name = '', , version = ''] = line
        .replace(/^\*/u, '')
        .trim()
        .split(/\s+/u);
      return {name, version, isDefault};
    });
}

/** The listed distros a run imported: those whose name starts with `acceptance-`. */
export function staleDistros(listed: readonly ListedDistro[]): string[] {
  return listed
    .map(distro => distro.name)
    .filter(name => name.startsWith(RUN_DISTRO_PREFIX));
}

/** Throws unless `bytes` have the digest `pinned` names. */
function checkPinned(bytes: Uint8Array, pinned: PinnedFile): void {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== pinned.sha256) {
    throw new Error(
      `${pinned.url} has sha256 ${digest}, not its pin ${pinned.sha256}`,
    );
  }
}

/** Downloads `pinned` through `download`, checks its digest, and writes it into `folder` as `name`, giving its path. */
async function pinnedFile(
  pinned: PinnedFile,
  download: (url: string) => Promise<Uint8Array>,
  folder: string,
  name: string,
): Promise<string> {
  const bytes = await download(pinned.url);
  checkPinned(bytes, pinned);
  const file = path.join(folder, name);
  writeFileSync(file, bytes);
  return file;
}

/**
 * Makes {@link WSL_USER} the default user of the imported Ubuntu distro `name`: turns cloud-init off and ends the
 * distro, so the next boot runs no cloud-init; writes the user and `/etc/wsl.conf` as root and ends the distro, so the
 * setting applies; checks that it now starts as that user, and ends it again, so the rows find it stopped as they find
 * the others. Throws when a step fails or the distro starts as another user.
 */
function withDefaultUser(command: CommandRunner, name: string): void {
  checked(command, 'wsl.exe', [
    '-d',
    name,
    '-u',
    'root',
    '--exec',
    'touch',
    CLOUD_INIT_OFF,
  ]);
  checked(command, 'wsl.exe', ['--terminate', name]);
  checked(command, 'wsl.exe', [
    '-d',
    name,
    '-u',
    'root',
    '--exec',
    'sh',
    '-c',
    WSL_USER_SCRIPT,
  ]);
  checked(command, 'wsl.exe', ['--terminate', name]);
  const user = wslText(
    checked(command, 'wsl.exe', ['-d', name, '--exec', 'id', '-un']),
  ).trim();
  if (user !== WSL_USER) {
    throw new Error(
      `${name} starts as ${JSON.stringify(user)}, not ${WSL_USER}, after its /etc/wsl.conf names ${WSL_USER} the default`,
    );
  }
  checked(command, 'wsl.exe', ['--terminate', name]);
}

/**
 * Prepares the `wsl` launch's distros: refuses a client that is not Windows, downloads both root files once through
 * `download` and checks their digests before anything is imported, and imports each under the run's names at WSL 2
 * and WSL 1, into the run folder; the two Ubuntu ones get their default user. The unregister step it gives removes
 * every one imported and reports a failure without throwing, so the run's later stops and its folder's removal still
 * run; a failed preparation unregisters the ones it had imported.
 */
export async function prepareRunDistros(
  command: CommandRunner,
  platform: NodeJS.Platform,
  runFolder: string,
  runId: string,
  rootFiles: RunRootFiles,
  download: (url: string) => Promise<Uint8Array>,
  report: (line: string) => void,
): Promise<RunWslDistros> {
  if (platform !== 'win32') {
    throw new Error(
      `the wsl launch needs a Windows client with WSL; this run's client is ${platform}`,
    );
  }
  const folder = path.join(runFolder, 'wsl');
  mkdirSync(folder, {recursive: true});
  const alpine = await pinnedFile(
    rootFiles.alpine,
    download,
    folder,
    'alpine-minirootfs.tar.gz',
  );
  const ubuntu = await pinnedFile(
    rootFiles.ubuntu,
    download,
    folder,
    'ubuntu-rootfs.tar.gz',
  );
  const distros = runDistros(runId);
  const imported: string[] = [];
  function unregister(): Promise<void> {
    for (const name of imported) {
      const result = command('wsl.exe', ['--unregister', name]);
      if (result.status !== 0) {
        report(
          `acceptance: wsl.exe --unregister ${name} failed (${String(result.status)}): ${wslText(result.stderr || result.stdout).trim()}`,
        );
      }
    }
    return Promise.resolve();
  }
  try {
    for (const [name, rootfs, version] of [
      [distros.wsl2, alpine, '2'],
      [distros.wsl1, alpine, '1'],
      [distros.ubuntu2, ubuntu, '2'],
      [distros.ubuntu1, ubuntu, '1'],
    ] as const) {
      checked(command, 'wsl.exe', [
        '--import',
        name,
        path.join(folder, name),
        rootfs,
        '--version',
        version,
      ]);
      imported.push(name);
    }
    withDefaultUser(command, distros.ubuntu2);
    withDefaultUser(command, distros.ubuntu1);
  } catch (error) {
    await unregister();
    throw error;
  }
  return {distros, unregister};
}

/**
 * Unregisters the distros of run `runId` that the client still lists, which a killed run left, and names the
 * `acceptance-*` distros of other runs, which stay because another run on the machine may still use them; both go to
 * `report`. A client with no distro, or no WSL, lists none (wsl.exe fails), and another platform has none.
 */
export function sweepRunDistros(
  command: CommandRunner,
  platform: NodeJS.Platform,
  runId: string,
  report: (line: string) => void,
): string[] {
  if (platform !== 'win32') {
    return [];
  }
  const listing = command('wsl.exe', ['-l', '-v']);
  if (listing.status !== 0) {
    return [];
  }
  const own = `${RUN_DISTRO_PREFIX}${runId}-`;
  const stale = staleDistros(listedDistros(wslText(listing.stdout)));
  const unregistered = stale.filter(name => name.startsWith(own));
  for (const name of unregistered) {
    checked(command, 'wsl.exe', ['--unregister', name]);
    report(`acceptance: unregistered ${name}, a WSL distro this run left`);
  }
  const others = stale.filter(name => !name.startsWith(own));
  if (others.length > 0) {
    report(
      `acceptance: the WSL distros of other runs stay: ${others.join(', ')} (wsl.exe --unregister <name> removes one)`,
    );
  }
  return unregistered;
}
