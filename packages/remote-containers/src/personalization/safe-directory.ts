/**
 * @fileoverview Git as the remote user may refuse the workspace folder of a bind mount for its owner (the
 * host's user is not the container's). When it does and the host folder belongs to the host's user, that one folder is
 * added to the container's system-wide Git safe-directory list, as root. Every failure is one log line; the connect goes
 * on.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {runScriptLines} from '../exec/script-lines.ts';
import {type EngineStepPorts, stepOf} from '../volumes/engine-step.ts';
import {asRoot} from '../volumes/clone-owner.ts';

/** The line the Git step prints when the container has no `git`. */
const NO_GIT = 'remote-oss: no git';

/** The step, as the remote user: Git's repository root of the folder in `REMOTE_OSS_FOLDER`, its errors on the output. */
const GIT_STEP = [
  `command -v git >/dev/null 2>&1 || { echo '${NO_GIT}'; exit 0; }`,
  'git -C "$REMOTE_OSS_FOLDER" rev-parse --show-toplevel 2>&1',
].join('\n');

/** The path Git names when it refuses a repository for its owner. */
const DUBIOUS = /detected dubious ownership in repository at '([^']+)'/;

/** Whether the host folder belongs to the host's user, or why that could not be told. */
export type HostOwner = 'owned' | {foreign: string} | {unreadable: string};

/** What the step needs: the target's channels and engine, and the decision about the host folder. */
export interface SafeDirectoryPorts {
  /** The channel into the container as the remote user. */
  channel: HostChannel;
  engine: EngineStepPorts;
  container: string;
  /** The window's workspace folder, as the container shows it. */
  folder: string;
  /** Whether the host user owns `source`, read where the bind source is. */
  ownerOf(source: string): Promise<HostOwner>;
  logger: Logger;
  cancellation: AbortSignal;
}

/** A bind mount of the container: the host folder and where the container shows it. */
interface BindMount {
  source: string;
  destination: string;
}

/** The bind mounts `docker inspect` lists for `container`, or why they could not be read. */
async function bindMountsOf(
  ports: SafeDirectoryPorts,
): Promise<BindMount[] | {failure: string}> {
  const read = await stepOf(ports.engine, [
    'inspect',
    '--format',
    '{{json .Mounts}}',
    ports.container,
  ]);
  if (!read.succeeded) {
    return {failure: read.detail};
  }
  try {
    const listed: unknown = JSON.parse(read.stdout);
    return (Array.isArray(listed) ? listed : []).flatMap(
      (each: {Type?: string; Source?: string; Destination?: string}) =>
        each.Type === 'bind' &&
        typeof each.Source === 'string' &&
        typeof each.Destination === 'string'
          ? [{source: each.Source, destination: each.Destination}]
          : [],
    );
  } catch {
    return {failure: 'the mounts are not JSON'};
  }
}

/** Whether `place` is `folder` or inside it. */
function within(place: string, folder: string): boolean {
  return place === folder || place.startsWith(`${folder.replace(/\/$/, '')}/`);
}

/** The safe-directory list as root, or why it could not be read; Git exits 1 for a list with no entry. */
async function listedAsRoot(
  ports: SafeDirectoryPorts,
): Promise<string[] | {failure: string}> {
  const outcome = await ports.engine.engine.run(
    asRoot(ports.container, [
      'git',
      'config',
      '--system',
      '--get-all',
      'safe.directory',
    ]),
    {kind: 'none'},
    ports.engine.options,
  );
  if (outcome.kind === 'failed') {
    return {failure: outcome.detail};
  }
  if (outcome.status === 1) {
    return [];
  }
  return outcome.status === 0
    ? outcome.stdout.split('\n').filter(line => line !== '')
    : {
        failure:
          outcome.stderr.trim() || `git exited with ${String(outcome.status)}`,
      };
}

/**
 * Adds the workspace folder to the container's system Git safe-directory list when Git as the remote user refuses it
 * for its owner and the host folder is the host user's. It never rejects.
 */
export async function addSafeDirectory(
  ports: SafeDirectoryPorts,
): Promise<void> {
  const {logger, folder} = ports;
  try {
    const asked = await runScriptLines(ports.channel, {
      script: GIT_STEP,
      interpreter: 'posixShell',
      environment: {REMOTE_OSS_FOLDER: folder},
      input: {kind: 'text', text: ''},
      cancellation: ports.cancellation,
    });
    if (asked.kind === 'failed') {
      logger.warn(
        `safe directory: Git was not asked about ${folder}: ${asked.detail}`,
      );
      return;
    }
    if (asked.status === 0) {
      logger.info(
        asked.lines[0] === NO_GIT
          ? `safe directory: the container has no git, so ${folder} is left as it is`
          : `safe directory: Git accepts ${folder}`,
      );
      return;
    }
    const refused = DUBIOUS.exec(asked.lines.join('\n'));
    if (refused === null) {
      logger.info(
        `safe directory: Git refused ${folder} for a reason other than its owner`,
      );
      return;
    }
    const [, path = ''] = refused;
    const mounts = await bindMountsOf(ports);
    if ('failure' in mounts) {
      logger.warn(
        `safe directory: the mounts could not be read: ${mounts.failure}`,
      );
      return;
    }
    const mount = mounts
      .filter(each => within(folder, each.destination))
      .sort(
        (left, right) => right.destination.length - left.destination.length,
      )[0];
    if (mount === undefined || !within(path, mount.destination)) {
      logger.info(
        `safe directory: ${path} is not in the workspace mount, so it is left as it is`,
      );
      return;
    }
    const owner = await ports.ownerOf(mount.source);
    if (owner !== 'owned') {
      logger.info(
        `safe directory: ${path} is left as it is: ${'foreign' in owner ? `its host folder is not the host user’s (${owner.foreign})` : `its host owner could not be read: ${owner.unreadable}`}`,
      );
      return;
    }
    const listed = await listedAsRoot(ports);
    if ('failure' in listed) {
      logger.warn(
        `safe directory: the list could not be read: ${listed.failure}`,
      );
      return;
    }
    if (listed.includes(path)) {
      logger.info(`safe directory: ${path} is listed already`);
      return;
    }
    const added = await stepOf(
      ports.engine,
      asRoot(ports.container, [
        'git',
        'config',
        '--system',
        '--add',
        'safe.directory',
        path,
      ]),
    );
    if (added.succeeded) {
      logger.info(`safe directory: ${path} is added to Git's system list`);
    } else {
      logger.warn(`safe directory: ${path} was not added: ${added.detail}`);
    }
  } catch (error) {
    logger.warn(`safe directory: ${folder} was not checked: ${String(error)}`);
  }
}

/** The script of the host owner read on a POSIX host: `$1` is the folder; GNU `stat` first, the BSD one after. */
const POSIX_OWNER_SCRIPT = [
  'owner=$(stat -c %u -- "$1" 2>/dev/null || stat -f %u -- "$1" 2>/dev/null) || exit 3',
  'echo "owner=$owner user=$(id -u)"',
].join('\n');

/**
 * The script of the host owner read on Windows: the folder is in `REMOTE_OSS_FOLDER`, never in the text. It prints the
 * owner's SID, the current user's SID and whether the user's token holds `BUILTIN\Administrators`, enabled or only to deny (an
 * unelevated member has it so), which is what Git for Windows compares.
 */
const WINDOWS_OWNER_SCRIPT = [
  "$owner = (Get-Item -LiteralPath $env:REMOTE_OSS_FOLDER).GetAccessControl('Owner').GetOwner([Security.Principal.SecurityIdentifier]).Value",
  '$user = [Security.Principal.WindowsIdentity]::GetCurrent()',
  "$admins = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')",
  "$denied = @($user.Claims | Where-Object { $_.Type -like '*denyonlysid' -and $_.Value -eq $admins.Value }).Count -gt 0",
  "$admin = if ($user.Groups.Contains($admins)) { 'enabled' } elseif ($denied) { 'denyonly' } else { 'no' }",
  '"owner=$owner user=$($user.User) admin=$admin"',
].join('\n');

/** The SID of `BUILTIN\Administrators`. */
const ADMINISTRATORS = 'S-1-5-32-544';

/** The facts the owner read prints: who owns the folder, who the user is, and how the user's token holds the administrators. */
const OWNER_FACTS =
  /^owner=(\S+) user=(\S+)(?: admin=(enabled|denyonly|no))?$/i;

/**
 * Whether the folder is the user's, from what the read printed: the owner is the user, or on Windows the administrators
 * with the user a member (Git for Windows' own rule).
 */
export function ownerOfFacts(
  platform: 'posix' | 'windows',
  printed: string,
): HostOwner | undefined {
  const facts = OWNER_FACTS.exec(printed.trim());
  const [, owner = '', user = '', admin = ''] = facts ?? [];
  if (facts === null) {
    return undefined;
  }
  const member =
    platform === 'windows' &&
    owner === ADMINISTRATORS &&
    (admin.toLowerCase() === 'enabled' || admin.toLowerCase() === 'denyonly');
  return owner === user || member
    ? 'owned'
    : {
        foreign: `owner ${owner}, user ${user}${admin === '' ? '' : `, administrators ${admin}`}`,
      };
}

/** A program run on the host the bind source is on. */
export type HostProgram = (
  program: string,
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
) => Promise<
  {status: number | undefined; stdout: string; stderr: string} | undefined
>;

/** The drive folders a Windows engine shows a mount's source under: Docker Desktop's, its older one and WSL's. */
const DRIVE_FOLDER =
  /^\/(?:run\/desktop\/mnt\/host|host_mnt|mnt)\/([a-z])(?:\/(.*))?$/i;

/**
 * The Windows path of the mount source `source` as a Windows engine reports it: a path with a drive letter as it is, a
 * drive folder of the engine's mapped back; anything else is no Windows path.
 */
export function windowsPathOf(source: string): string | undefined {
  if (/^[a-z]:[\\/]/i.test(source)) {
    return source;
  }
  const mapped = DRIVE_FOLDER.exec(source);
  const [, drive = '', rest = ''] = mapped ?? [];
  return mapped === null
    ? undefined
    : `${drive.toUpperCase()}:\\${rest.replaceAll('/', '\\')}`;
}

/** What the owner read's program printed for `source`, or why there is none. */
async function ownerOutcomeOf(
  platform: 'posix' | 'windows',
  run: HostProgram,
  source: string,
): Promise<
  | {
      status: number | undefined;
      stdout: string;
      stderr: string;
      program: string;
    }
  | string
> {
  const program = platform === 'posix' ? 'sh' : 'powershell';
  let outcome: Awaited<ReturnType<HostProgram>>;
  if (platform === 'posix') {
    outcome = await run(program, ['-c', POSIX_OWNER_SCRIPT, 'sh', source], {});
  } else {
    const windowsPath = windowsPathOf(source);
    if (windowsPath === undefined) {
      return `${source} is not a path of a Windows drive`;
    }
    outcome = await run(
      program,
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_OWNER_SCRIPT],
      {REMOTE_OSS_FOLDER: windowsPath},
    );
  }
  return outcome === undefined
    ? `${program} did not run for ${source}`
    : {...outcome, program};
}

/** The owner read of the host `platform` names, over `run`; Windows reads the source's Windows path or nothing. */
export function ownerReadOf(
  platform: 'posix' | 'windows',
  run: HostProgram,
): SafeDirectoryPorts['ownerOf'] {
  return async source => {
    const outcome = await ownerOutcomeOf(platform, run, source);
    if (typeof outcome === 'string') {
      return {unreadable: outcome};
    }
    const decided =
      outcome.status === 0 ? ownerOfFacts(platform, outcome.stdout) : undefined;
    return (
      decided ?? {
        unreadable: `${outcome.program} read ${source} and ended ${String(outcome.status)} printing "${outcome.stdout.trim().slice(0, 200)}" and "${outcome.stderr.trim().slice(0, 200)}"`,
      }
    );
  };
}
