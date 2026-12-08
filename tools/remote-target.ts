/**
 * @fileoverview remote-target: the acceptance launches at a commit of the public repository, run on a Windows or macOS
 * target over SSH, in the desktop session of the target's account, with the run's logs copied back. These runs are for
 * iterating only; the evidence for a merge stays the hosted Actions runs.
 *
 *   node tools/remote-target.ts --target <name> --commit <sha> --launches <entry>[,<entry>...]
 *
 * The targets file (REMOTE_TARGET_FILE, else ~/.config/remote-target/targets.json) names each target's system, address,
 * account, key, pinned host key, the minutes a run may take and, for Windows, bundle folder; it never lives in the
 * repository (tests/acceptance/README.md gives its form). SSH runs with a config file of the run's own: the pinned key
 * alone, batch mode, no agent, no forwarding and no environment sent. The target's side is
 * tools/remote-target/windows.ps1 or tools/remote-target/macos.sh. The logs come back into
 * <runs>/<target>/<sha8>-<UTC time>/ (REMOTE_TARGET_RUNS, else ~/remote-target/runs), and the command exits with 0 when
 * the launches passed, else with one of {@link EXIT_CODES}.
 */

import {spawn, spawnSync} from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {chosenLaunches} from './acceptance.ts';
import {
  type Launch,
  launchesOf,
  needsDevContainerImage,
} from './acceptance-launches.ts';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/** The repository the target clones, over https and with no credentials. */
export const PUBLIC_REPOSITORY = 'https://github.com/remote-oss/remote.git';

/** The command's exit codes, beside 0 for launches that passed. */
export const EXIT_CODES = {
  /**
   * The launches failed, or the target's task or job failed before they ended. The target gives this one code for any
   * failed launches, since their own code, a count of failures, could read as one of the codes below.
   */
  launchesFailed: 1,
  /** Refused before the launches ran: the environment, the target, the launches, the commit or the session. */
  refused: 2,
  /** The target refused: its environment, its bundle, its clone, its task or job, or its engine's disk image. */
  targetRefused: 65,
  /** Another run holds the target's run.lock. */
  busy: 75,
  /** The run passed its minutes, and the target ended it. */
  timedOut: 124,
  /** The SSH session was lost before the target's side ended. */
  connectionLost: 125,
  /** The target's task ended with no exit file. */
  noExitFile: 126,
  /** The run was cancelled from here, and the target ended it. */
  cancelled: 130,
} as const;

/** The SSH host name of the run's config file; the address is only in that file. */
const SSH_ALIAS = 'remote-target';

/** The minutes a run may take when its target names none. */
const DEFAULT_MINUTES = 90;

/** The minutes past a run's own limit after which this side ends the session itself. */
const GRACE_MINUTES = 10;

/** One target of the targets file. */
export interface TargetEntry {
  /** The target's system: `windows` when the file names none. */
  system: 'windows' | 'macos';
  /** Its address or host name. */
  host: string;
  /** The account the runs log in as, whose desktop session runs the editor. */
  user: string;
  /** The pinned host key, `<type> <base64>`. */
  hostKey: string;
  /** The private key file the runs log in with. */
  identity: string;
  /** On Windows, the folder of the target's bundle: SHA256SUMS, the distro's root file system, debs\ and win\. */
  bundle?: string;
  /** The file of the target's image that holds its version, when it has one. */
  imageVersionFile?: string;
  /** On macOS, the SHA256SUMS file of the target's image that pins the engine's disk image in colima's cache. */
  engineImageSums?: string;
  /** The minutes a run may take. */
  minutes: number;
}

/** A Windows drive path, and an absolute macOS path. */
const PATH_FORMS = {
  windows: /^[A-Za-z]:\\[A-Za-z0-9 ._\\-]*$/u,
  macos: /^\/[A-Za-z0-9 ._/-]*$/u,
} as const;

/** The fields of a launch that only a later setup of the target can serve, each with its test. */
const UNSERVED_FIELDS: ReadonlyArray<
  readonly [string, (launch: Launch) => boolean]
> = [
  ['needsDevContainerImage', needsDevContainerImage],
  [
    'runner-remote',
    launch => 'runner' in launch && launch.runner === 'runner-remote',
  ],
  ['wslDistros', launch => launch.wslDistros === true],
  ['windowsHost', launch => launch.windowsHost === true],
  ['windowsClient', launch => launch.windowsClient === true],
  ['sshClient', launch => launch.sshClient !== undefined],
  ['engine', launch => launch.engine !== undefined],
  ['registry', launch => launch.registry === true],
];

/** The names of the variables of `environment` that may hold a token: GH_TOKEN, GITHUB_TOKEN and any `*_TOKEN`. */
export function tokenNames(
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  return Object.keys(environment)
    .filter(name => name.endsWith('_TOKEN') && environment[name] !== undefined)
    .sort();
}

/** The named target of a targets file's text, or why it cannot be used. */
export function targetOf(text: string, name: string): TargetEntry | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return `the targets file is not JSON: ${messageOf(error)}`;
  }
  const targets = (parsed as {targets?: Record<string, unknown>}).targets;
  const entry = targets?.[name] as Partial<TargetEntry> | undefined;
  if (typeof entry !== 'object') {
    return `the targets file has no target '${name}'`;
  }
  const system = (entry.system as unknown) ?? 'windows';
  if (system !== 'windows' && system !== 'macos') {
    return `target '${name}': system is windows or macos, not ${JSON.stringify(system)}`;
  }
  const checks: ReadonlyArray<readonly [keyof TargetEntry, RegExp]> = [
    ['host', /^[A-Za-z0-9.:-]+$/u],
    ['user', /^[A-Za-z0-9._-]+$/u],
    ['hostKey', /^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [A-Za-z0-9+/=]+$/u],
    ['identity', /^\S+$/u],
    // only a Windows target has a bundle
    ...(system === 'windows' ? [['bundle', PATH_FORMS.windows] as const] : []),
  ];
  for (const [field, form] of checks) {
    const value = entry[field];
    if (typeof value !== 'string' || !form.test(value)) {
      return `target '${name}': ${field} is missing or not of the form ${String(form)}`;
    }
  }
  const versionFile = entry.imageVersionFile;
  if (versionFile !== undefined && !PATH_FORMS[system].test(versionFile)) {
    return `target '${name}': imageVersionFile is not a ${system === 'windows' ? 'drive' : 'macOS'} path`;
  }
  const sums = entry.engineImageSums;
  if (
    sums !== undefined &&
    (system !== 'macos' || !PATH_FORMS.macos.test(sums))
  ) {
    return `target '${name}': engineImageSums is the absolute path of a file on a macOS target`;
  }
  const minutes = entry.minutes ?? DEFAULT_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1) {
    return `target '${name}': minutes is not a whole number above 0`;
  }
  return {...(entry as TargetEntry), system, minutes};
}

/** Why a target cannot run `launches` yet: the first launch with a field its setup does not serve. */
export function launchRefusal(launches: readonly Launch[]): string | undefined {
  for (const launch of launches) {
    const field = UNSERVED_FIELDS.find(([, needs]) => needs(launch))?.[0];
    if (field !== undefined) {
      return `the launch ${launch.label} needs ${field}, which a remote target does not set up yet`;
    }
  }
  return undefined;
}

/** The run's SSH config: the pinned key alone, batch mode, the target's key only, and nothing forwarded or sent. */
export function sshConfigText(target: TargetEntry, knownHosts: string): string {
  return [
    `Host ${SSH_ALIAS}`,
    `  HostName ${target.host}`,
    `  User ${target.user}`,
    `  IdentityFile ${target.identity.replace(/^~(?=\/)/u, homedir())}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  BatchMode yes',
    '  StrictHostKeyChecking yes',
    `  HostKeyAlias ${SSH_ALIAS}`,
    `  UserKnownHostsFile ${knownHosts}`,
    '  GlobalKnownHostsFile none',
    '  ForwardAgent no',
    '  ForwardX11 no',
    '  ClearAllForwardings yes',
    '  ConnectTimeout 15',
    '  ServerAliveInterval 15',
    '  ServerAliveCountMax 4',
    '  LogLevel ERROR',
    '',
  ].join('\n');
}

/** The account's console session in `query user`'s listing: its id and state, or nothing when it has none. */
export function consoleSessionOf(
  listing: string,
  account: string,
): {id: number; state: string} | undefined {
  for (const line of listing.split(/\r?\n/u)) {
    const fields = /^[ >](\S+)\s+console\s+(\d+)\s+(\S+)/u.exec(line);
    if (fields?.[1]?.toLowerCase() === account.toLowerCase()) {
      return {id: Number(fields[2]), state: String(fields[3])};
    }
  }
  return undefined;
}

/** Why the account's desktop cannot take a run: no console session, or one that is not Active. */
export function sessionRefusal(
  listing: string,
  account: string,
): string | undefined {
  const session = consoleSessionOf(listing, account);
  if (session === undefined) {
    return `the account ${account} has no console session, so no desktop for the editor`;
  }
  return session.state === 'Active'
    ? undefined
    : `the account ${account}'s console session ${String(session.id)} is ${session.state}, not Active`;
}

/**
 * Why a Mac's desktop cannot take a run: its console, as `stat -f%Su /dev/console` prints its owner, is not the
 * account's (it is root's at the login window).
 */
export function consoleOwnerRefusal(
  owner: string,
  account: string,
): string | undefined {
  return owner.trim() === account
    ? undefined
    : `the console is ${owner.trim()}'s, not the account ${account}'s (root's at the login window), so there is no desktop for the editor`;
}

/** What this side does differently for each system: the target's script, the first command and its session check. */
const SYSTEMS = {
  windows: {
    script: 'windows.ps1',
    firstCommand:
      '(if not exist remote-target\\incoming mkdir remote-target\\incoming) & query user',
    sessionCheck: sessionRefusal,
  },
  macos: {
    script: 'macos.sh',
    firstCommand: 'mkdir -p remote-target/incoming && stat -f%Su /dev/console',
    sessionCheck: consoleOwnerRefusal,
  },
} as const;

/** A git command's outcome, as the commit check reads it. */
export interface GitOutcome {
  status: number | null;
  stdout: string;
}

/**
 * Why the target cannot fetch `commit`: not a full sha, or neither a branch's or tag's tip on the public repository nor
 * an ancestor of its main branch's tip.
 */
export function commitRefusal(
  commit: string,
  runGit: (parameters: readonly string[]) => GitOutcome,
): string | undefined {
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    return `--commit takes a full sha, not '${commit}'`;
  }
  const listing = runGit(['ls-remote', PUBLIC_REPOSITORY]);
  if (listing.status !== 0) {
    return `git ls-remote ${PUBLIC_REPOSITORY} failed`;
  }
  const tips = new Map(
    listing.stdout
      .split('\n')
      .map(line => line.split('\t'))
      .filter(fields => fields.length === 2)
      .map(([object, name]) => [String(name), String(object)]),
  );
  if ([...tips.values()].includes(commit)) {
    return undefined;
  }
  const mainTip = tips.get('refs/heads/main');
  if (
    mainTip !== undefined &&
    (runGit(['cat-file', '-e', `${mainTip}^{commit}`]).status === 0 ||
      runGit(['fetch', '--quiet', PUBLIC_REPOSITORY, 'refs/heads/main'])
        .status === 0) &&
    runGit(['merge-base', '--is-ancestor', commit, mainTip]).status === 0
  ) {
    return undefined;
  }
  return `${commit} is neither a tip on ${PUBLIC_REPOSITORY} nor an ancestor of its main branch, so the target cannot fetch it`;
}

/** The run's id: its UTC start time and the commit's first eight characters. */
export function runIdOf(commit: string, started: Date): string {
  const stamp = started.toISOString().replace(/[-:]/gu, '').slice(0, 15);
  return `${stamp}Z-${commit.slice(0, 8)}`;
}

/** The command the target's shell runs for a phase of the run. */
export function targetCommand(
  phase: 'run' | 'cancel',
  runId: string,
  fields: {
    commit: string;
    launches: string;
    target: string;
    entry: TargetEntry;
  },
): string {
  const versionFile = fields.entry.imageVersionFile ?? '';
  if (fields.entry.system === 'macos') {
    const common = `/bin/bash remote-target/incoming/${runId}.sh --phase ${phase} --run-id ${runId}`;
    return phase === 'cancel'
      ? common
      : [
          common,
          `--commit ${fields.commit}`,
          `--launches '${fields.launches}'`,
          `--target ${fields.target}`,
          `--image-version-file '${versionFile}'`,
          `--engine-image-sums '${fields.entry.engineImageSums ?? ''}'`,
          `--minutes ${String(fields.entry.minutes)}`,
        ].join(' ');
  }
  const script = `remote-target\\incoming\\${runId}.ps1`;
  const common = `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${script} -Phase ${phase} -RunId ${runId}`;
  if (phase === 'cancel') {
    return common;
  }
  return [
    common,
    `-Commit ${fields.commit}`,
    `-Launches "${fields.launches}"`,
    `-Target ${fields.target}`,
    `-Bundle "${String(fields.entry.bundle)}"`,
    `-ImageVersionFile "${versionFile}"`,
    `-Minutes ${String(fields.entry.minutes)}`,
  ].join(' ');
}

/** What the command says, and its exit code, for the SSH session's exit status. */
export function endOf(sshStatus: number | null): {code: number; line?: string} {
  switch (sshStatus) {
    case 255:
    case null:
      return {
        code: EXIT_CODES.connectionLost,
        line: 'the SSH session was lost before the target ended the run',
      };
    case EXIT_CODES.launchesFailed:
      return {
        code: sshStatus,
        line: "the launches failed, or the target's task or job failed before they ended",
      };
    case EXIT_CODES.targetRefused:
      return {code: sshStatus, line: 'the target refused the run'};
    case EXIT_CODES.busy:
      return {code: sshStatus, line: 'the target is busy with another run'};
    case EXIT_CODES.timedOut:
      return {code: sshStatus, line: 'the run passed its minutes'};
    case EXIT_CODES.noExitFile:
      return {
        code: sshStatus,
        line: "the target's task ended with no exit file",
      };
    default:
      return {code: sshStatus};
  }
}

/** The command's usage line. */
const USAGE =
  'usage: node tools/remote-target.ts --target <name> --commit <sha> --launches <entry>[,<entry>...]';

/** The command line's values, or the usage error. */
export function parsedArguments(
  commandArguments: readonly string[],
): {target: string; commit: string; launches: string} | string {
  const values = new Map<string, string>();
  for (let index = 0; index < commandArguments.length; index += 2) {
    const flag = String(commandArguments[index]);
    const value = commandArguments[index + 1];
    if (
      !['--target', '--commit', '--launches'].includes(flag) ||
      value === undefined
    ) {
      return USAGE;
    }
    values.set(flag, value);
  }
  // only the three flags are taken, so three values are all of them
  if (values.size !== 3) {
    return USAGE;
  }
  const launches = String(values.get('--launches'));
  if (!/^[A-Za-z0-9:,.+@!_/-]+$/u.test(launches)) {
    return `--launches takes the harness's entries (letters, digits and :,.+@!_/-), not '${launches}'`;
  }
  const target = String(values.get('--target'));
  if (!/^[a-z0-9-]+$/u.test(target)) {
    return `--target takes a target's name (a-z, 0-9 and -), not '${target}'`;
  }
  return {target, commit: String(values.get('--commit')), launches};
}

/** Prints a line of the command's own, and keeps it in the run's log file. */
function report(logFile: string, line: string): void {
  console.log(`remote-target: ${line}`);
  appendFileSync(logFile, `remote-target: ${line}\n`);
}

/** Prints a refusal made before any SSH, and returns the refused exit code. */
function refusedWith(reason: string): number {
  console.error(`remote-target: refused: ${reason}`);
  return EXIT_CODES.refused;
}

/** The command each program the tool runs is started with: the program, then the arguments that come before the tool's own. */
export interface RemoteTargetPrograms {
  sshCommand: readonly [string, ...string[]];
  scpCommand: readonly [string, ...string[]];
  gitCommand: readonly [string, ...string[]];
}

/** The programs of the machine the tool runs on. */
const SYSTEM_PROGRAMS: RemoteTargetPrograms = {
  sshCommand: ['ssh'],
  scpCommand: ['scp'],
  gitCommand: ['git'],
};

/** Runs the command, and returns its exit code. */
export async function main(
  commandArguments: readonly string[],
  programs: RemoteTargetPrograms = SYSTEM_PROGRAMS,
): Promise<number> {
  const tokens = tokenNames(process.env);
  if (tokens.length > 0) {
    return refusedWith(
      `the environment has ${tokens.join(', ')}; no token goes to a target`,
    );
  }
  const parsed = parsedArguments(commandArguments);
  if (typeof parsed === 'string') {
    console.error(`remote-target: ${parsed}`);
    return EXIT_CODES.refused;
  }
  const targetsFile =
    process.env.REMOTE_TARGET_FILE ??
    path.join(homedir(), '.config', 'remote-target', 'targets.json');
  if (!existsSync(targetsFile)) {
    return refusedWith(`there is no targets file at ${targetsFile}`);
  }
  const entry = targetOf(readFileSync(targetsFile, 'utf8'), parsed.target);
  if (typeof entry === 'string') {
    return refusedWith(entry);
  }
  const chosen = chosenLaunches(
    launchesOf(REPOSITORY_ROOT),
    parsed.launches.split(','),
  );
  const launchProblem =
    typeof chosen === 'string' ? chosen : launchRefusal(chosen);
  if (launchProblem !== undefined) {
    return refusedWith(launchProblem);
  }
  const commitProblem = commitRefusal(parsed.commit, parameters => {
    const outcome = spawnSync(
      programs.gitCommand[0],
      [
        ...programs.gitCommand.slice(1),
        '-c',
        'credential.helper=',
        ...parameters,
      ],
      {
        cwd: REPOSITORY_ROOT,
        encoding: 'utf8',
        env: {...process.env, GIT_TERMINAL_PROMPT: '0'},
      },
    );
    return {status: outcome.status, stdout: outcome.stdout};
  });
  if (commitProblem !== undefined) {
    return refusedWith(commitProblem);
  }
  const started = new Date();
  const runId = runIdOf(parsed.commit, started);
  const runFolder = path.join(
    process.env.REMOTE_TARGET_RUNS ??
      path.join(homedir(), 'remote-target', 'runs'),
    parsed.target,
    `${parsed.commit.slice(0, 8)}-${runId.slice(0, 16)}`,
  );
  mkdirSync(runFolder, {recursive: true});
  const logFile = path.join(runFolder, 'remote-target.log');
  const sshFolder = mkdtempSync(path.join(tmpdir(), 'remote-target-'));
  try {
    const knownHosts = path.join(sshFolder, 'known_hosts');
    writeFileSync(knownHosts, `${SSH_ALIAS} ${entry.hostKey}\n`);
    const config = path.join(sshFolder, 'config');
    writeFileSync(config, sshConfigText(entry, knownHosts));
    const sshEnvironment: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: homedir(),
    };
    function remote(command: string) {
      return spawnSync(
        programs.sshCommand[0],
        [...programs.sshCommand.slice(1), '-F', config, SSH_ALIAS, command],
        {encoding: 'utf8', env: sshEnvironment},
      );
    }
    report(
      logFile,
      `run ${runId} of ${parsed.commit} on ${parsed.target}: ${parsed.launches}`,
    );
    const system = SYSTEMS[entry.system];
    const first = remote(system.firstCommand);
    if (
      /Host key verification failed|HOST IDENTIFICATION HAS CHANGED/u.test(
        first.stderr,
      )
    ) {
      report(
        logFile,
        `refused: the host key of ${parsed.target} is not its pinned key`,
      );
      return EXIT_CODES.refused;
    }
    if (first.status === 255) {
      report(
        logFile,
        `could not reach ${parsed.target}: ${first.stderr.trim()}`,
      );
      return EXIT_CODES.connectionLost;
    }
    const session = system.sessionCheck(first.stdout, entry.user);
    if (session !== undefined) {
      report(logFile, `refused: ${session}`);
      return EXIT_CODES.refused;
    }
    const sums = entry.engineImageSums;
    if (sums !== undefined) {
      const pinCheck = remote(`shasum -a 256 -c '${sums}'`);
      if (pinCheck.status !== 0) {
        report(
          logFile,
          `refused: the engine's disk image does not match its pin in ${sums}: ${`${pinCheck.stdout}${pinCheck.stderr}`.trim()}`,
        );
        return EXIT_CODES.targetRefused;
      }
      report(logFile, `the engine's disk image matches its pin in ${sums}`);
    }
    const upload = spawnSync(
      programs.scpCommand[0],
      [
        ...programs.scpCommand.slice(1),
        '-F',
        config,
        '-q',
        path.join(REPOSITORY_ROOT, 'tools', 'remote-target', system.script),
        `${SSH_ALIAS}:remote-target/incoming/${runId}${path.extname(system.script)}`,
      ],
      {encoding: 'utf8', env: sshEnvironment},
    );
    if (upload.status !== 0) {
      report(
        logFile,
        `could not copy the target's script: ${upload.stderr.trim()}`,
      );
      return EXIT_CODES.connectionLost;
    }
    const fields = {...parsed, entry};
    let ending: number | undefined;
    function endRun(code: number, line: string): void {
      if (ending === undefined) {
        ending = code;
        report(logFile, line);
        runSession.kill();
      }
    }
    // The handlers are in place before the run session starts (#4334): a signal that came between the two would end
    // the command by its default action, with no cancel phase, and leave the run going on the target. A handler runs
    // on a later turn of the event loop than this one, so it always finds the session started.
    const signals = ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const;
    for (const signal of signals) {
      process.once(signal, () => {
        endRun(
          EXIT_CODES.cancelled,
          `cancelled by ${signal}: the target ends the run`,
        );
      });
    }
    const runSession = spawn(
      programs.sshCommand[0],
      [
        ...programs.sshCommand.slice(1),
        '-F',
        config,
        SSH_ALIAS,
        targetCommand('run', runId, fields),
      ],
      {env: sshEnvironment, stdio: ['ignore', 'pipe', 'pipe']},
    );
    for (const stream of [runSession.stdout, runSession.stderr]) {
      stream.on('data', (chunk: Buffer) => {
        process.stdout.write(chunk);
        appendFileSync(logFile, chunk);
      });
    }
    const backstop = setTimeout(
      () => {
        endRun(
          EXIT_CODES.timedOut,
          `no end from the target ${String(GRACE_MINUTES)} minutes past the run's limit`,
        );
      },
      (entry.minutes + GRACE_MINUTES) * 60_000,
    );
    const sshStatus = await new Promise<number | null>(resolve => {
      runSession.on('close', resolve);
    });
    clearTimeout(backstop);
    let end = endOf(sshStatus);
    if (ending !== undefined) {
      const cancel = remote(targetCommand('cancel', runId, fields));
      appendFileSync(logFile, cancel.stdout + cancel.stderr);
      process.stdout.write(cancel.stdout);
      end = {code: ending};
    }
    if (end.line !== undefined) {
      report(logFile, end.line);
    }
    const copy = spawnSync(
      programs.scpCommand[0],
      [
        ...programs.scpCommand.slice(1),
        '-F',
        config,
        '-q',
        '-r',
        `${SSH_ALIAS}:remote-target/runs/${runId}`,
        path.join(runFolder, 'target'),
      ],
      {encoding: 'utf8', env: sshEnvironment},
    );
    report(
      logFile,
      copy.status === 0
        ? `the run's folder is copied back to ${path.join(runFolder, 'target')}`
        : `the run's folder could not be copied back: ${copy.stderr.trim()}`,
    );
    report(logFile, `exit code ${String(end.code)}`);
    return end.code;
  } finally {
    rmSync(sshFolder, {recursive: true, force: true});
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
