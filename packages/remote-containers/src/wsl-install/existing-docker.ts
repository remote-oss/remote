/**
 * @fileoverview The distro half of Install Docker in WSL: installing a distro when WSL has none, reading and validating
 * the distro Docker goes into, and asking whether to go on when Docker is already there. Every check reads from scratch.
 * The texts are given back for the caller to show, and nothing here shows anything.
 */

import {type ProgramEnvironment, systemProgramPath} from 'lib-host';
import type {DistroInventory, ExecRequest, RunFailed, WslRunner} from 'lib-wsl';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {distroArgumentOf, recheckAfterDistroInstall} from './after-install.ts';

/**
 * The English templates of the distro steps, by their string ids. S383 and S399 are carried in the table with no surface:
 * S384 names the distro, and S105 and S341 say the distro is under WSL 1.
 */
const EXISTING_DOCKER_TEMPLATES = {
  S207: 'Installing WSL distribution.',
  S222: 'Listing installed WSL distributions.',
  S284: 'Reading distribution information.',
  S105: 'Default distro is not using WSL version 2.',
  S341: 'The WSL distro is running with WSL 1.',
  S106: 'Default user in WSL is root, requiring a regular user.',
  S383: 'Unsupported WSL distribution.',
  S384: 'Unsupported WSL distribution: {0}',
  S399: 'WSL 2 distro required.',
  S142: 'Docker is already installed in WSL.',
  S269: 'Path: {0}',
  S288: 'Reinstall',
  Cancel: 'Cancel',
} as const;

/** The distro installed when WSL has none: the name `wsl.exe --install -d` takes. */
const DISTRO_TO_INSTALL = 'Ubuntu';

/** The `ID` words of `/etc/os-release` whose distros Docker's apt repository serves. */
const SUPPORTED_IDS: readonly string[] = ['ubuntu', 'debian'];

/** What the distro steps run and tell. */
export interface DistroStepsPorts {
  runner: WslRunner;
  inventory: DistroInventory;
  /** Tells the user the step the command is at. */
  progress(text: string): void;
  /** The environment of this process, which names the system folder of the `wsl.exe` the terminal runs. */
  environment: ProgramEnvironment;
  /** Runs the program `argv` names in the editor's terminal and resolves when its process ends. */
  terminal(
    argv: readonly string[],
    cancellation: AbortSignal,
  ): Promise<
    | {readonly kind: 'exited'; readonly status: number | undefined}
    | {readonly kind: 'cancelled'}
  >;
  translate: Translate;
}

/** A run that could not give its result, or a program that ended in failure. */
interface StepFailed {
  readonly kind: 'failed';
  readonly detail: string;
}

/** A stop with the text to show. */
interface StepStopped {
  readonly kind: 'stopped';
  readonly message: string;
}

/** What installing the missing distro gave. */
export type DistroInstallOutcome =
  | {readonly kind: 'found'; readonly name: string}
  | StepStopped
  | {readonly kind: 'cancelled'};

/** Where the distro under validation comes from: the one WSL had as default, or the one this command installed. */
export type DistroOrigin = 'existing' | 'installed';

/** What the validation gave. */
export type ValidationOutcome =
  | {readonly kind: 'valid'; readonly name: string}
  | StepFailed
  | StepStopped
  | {readonly kind: 'cancelled'};

/** What looking for Docker in the distro gave. */
export type DockerLookup =
  | {readonly kind: 'present'; readonly path: string}
  | {readonly kind: 'absent'}
  | StepFailed
  | {readonly kind: 'cancelled'};

/** What the reinstall question needs of the editor: a modal with a message, a detail and buttons. */
export interface ReinstallPorts {
  /** Gives the text of the button that was pressed, or nothing when the dialog was dismissed. */
  question(
    message: string,
    detail: string,
    buttons: readonly string[],
  ): Promise<string | undefined>;
  translate: Translate;
}

/** What a program in the distro printed and how it ended. */
type Printed =
  | {
      readonly kind: 'ran';
      readonly lines: readonly string[];
      readonly status: number;
    }
  | RunFailed;

/** Runs `program` in `distro`, as `user` when named, and gives its output lines. */
async function printedBy(
  runner: WslRunner,
  request: Pick<
    ExecRequest,
    'distro' | 'user' | 'program' | 'programArguments'
  >,
  cancellation: AbortSignal,
): Promise<Printed> {
  const lines: string[] = [];
  const finished = await runner.exec(
    {...request, environment: {}, input: {kind: 'none'}, cancellation},
    line => lines.push(line),
  );
  return finished.kind === 'failed'
    ? finished
    : {kind: 'ran', lines, status: finished.status};
}

/** The lines of a program that ended with status 0, or the failure of a run that could not give them. */
function succeeded(
  printed: Printed,
  what: string,
): {readonly kind: 'ran'; readonly lines: readonly string[]} | StepFailed {
  if (printed.kind === 'failed') {
    return {
      kind: 'failed',
      detail: `${what}: ${printed.failure.kind}: ${printed.failure.detail}`,
    };
  }
  return printed.status === 0
    ? printed
    : {
        kind: 'failed',
        detail: `${what} ended with status ${String(printed.status)}`,
      };
}

/** The words of the `ID` and `ID_LIKE` lines of an `os-release` file, in lower case. */
function identityWords(lines: readonly string[]): string[] {
  return lines.flatMap(line => {
    const matched = /^(?:ID|ID_LIKE)=(.*)$/.exec(line.trim());
    return matched === null
      ? []
      : (matched[1] ?? '')
          .replace(/^["']|["']$/g, '')
          .toLowerCase()
          .split(/\s+/)
          .filter(word => word !== '');
  });
}

/** Whether `signal` has fired by now; a call, so a check after an await is not read as the check before it. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** The stop with the text of `template`. */
function stoppedWith(
  ports: Pick<DistroStepsPorts, 'translate'>,
  template: string,
  texts: readonly string[] = [],
): StepStopped {
  return {kind: 'stopped', message: filled(ports.translate, template, texts)};
}

/**
 * Installs the distro WSL lacks in the editor's terminal, where the distro's first start asks the user for a user name,
 * waits for that terminal's process to end, then finds the distro in the list: S207 while it installs, S222 while the list
 * is read. How the terminal's process ended does not matter; the list says whether a distro came of it. A name from the
 * list that starts with a dash stops instead of becoming an argument.
 */
export async function installMissingDistro(
  ports: DistroStepsPorts,
  cancellation: AbortSignal,
): Promise<DistroInstallOutcome> {
  ports.progress(ports.translate(EXISTING_DOCKER_TEMPLATES.S207));
  const ended = await ports.terminal(
    [
      systemProgramPath('wsl.exe', ports.environment),
      '--install',
      '-d',
      DISTRO_TO_INSTALL,
    ],
    cancellation,
  );
  if (ended.kind === 'cancelled') {
    return {kind: 'cancelled'};
  }
  ports.progress(ports.translate(EXISTING_DOCKER_TEMPLATES.S222));
  const found = await recheckAfterDistroInstall(ports, cancellation);
  if (found.kind !== 'found') {
    return found;
  }
  const argument = distroArgumentOf(found.name, ports);
  return argument.kind === 'argument'
    ? {kind: 'found', name: argument.name}
    : argument;
}

/**
 * Reads the distro `name` and checks it before Docker goes into it, under S284: it runs under WSL 2 (S105 for the
 * distro that was there, S341 for the one this command installed), its `os-release` names a distro Docker's apt repository
 * serves (S384 with the name), and its default user is not root (S106). Nothing is installed by a failed check.
 */
export async function validateDistro(
  ports: DistroStepsPorts,
  name: string,
  origin: DistroOrigin,
  cancellation: AbortSignal,
): Promise<ValidationOutcome> {
  ports.progress(ports.translate(EXISTING_DOCKER_TEMPLATES.S284));
  const listed = await ports.inventory.distros(
    {includeDockerDesktop: false},
    cancellation,
  );
  if (isAborted(cancellation)) {
    return {kind: 'cancelled'};
  }
  if (listed.kind !== 'rows') {
    return {
      kind: 'failed',
      detail: `the distro list is not readable: ${listed.kind}`,
    };
  }
  if (listed.rows.find(entry => entry.name === name)?.version !== 2) {
    return stoppedWith(
      ports,
      origin === 'existing'
        ? EXISTING_DOCKER_TEMPLATES.S105
        : EXISTING_DOCKER_TEMPLATES.S341,
    );
  }
  const identity = await printedBy(
    ports.runner,
    {
      distro: name,
      user: 'root',
      program: 'cat',
      programArguments: ['/etc/os-release'],
    },
    cancellation,
  );
  if (isAborted(cancellation)) {
    return {kind: 'cancelled'};
  }
  const identityRead = succeeded(identity, 'reading /etc/os-release');
  if (identityRead.kind === 'failed') {
    return identityRead;
  }
  if (
    !identityWords(identityRead.lines).some(word =>
      SUPPORTED_IDS.includes(word),
    )
  ) {
    return stoppedWith(ports, EXISTING_DOCKER_TEMPLATES.S384, [name]);
  }
  const user = await printedBy(
    ports.runner,
    {distro: name, program: 'id', programArguments: ['-un']},
    cancellation,
  );
  if (isAborted(cancellation)) {
    return {kind: 'cancelled'};
  }
  const userRead = succeeded(user, 'reading the default user');
  if (userRead.kind === 'failed') {
    return userRead;
  }
  return userRead.lines[0]?.trim() === 'root'
    ? stoppedWith(ports, EXISTING_DOCKER_TEMPLATES.S106)
    : {kind: 'valid', name};
}

/** Looks for the `docker` program the default user of the distro `name` would run, and gives its path. */
export async function findDocker(
  runner: WslRunner,
  name: string,
  cancellation: AbortSignal,
): Promise<DockerLookup> {
  const printed = await printedBy(
    runner,
    {
      distro: name,
      program: 'sh',
      programArguments: ['-c', 'command -v docker'],
    },
    cancellation,
  );
  if (isAborted(cancellation)) {
    return {kind: 'cancelled'};
  }
  if (printed.kind === 'failed') {
    return succeeded(printed, 'looking for docker') as StepFailed;
  }
  const path = printed.lines[0]?.trim() ?? '';
  return printed.status === 0 && path !== ''
    ? {kind: 'present', path}
    : {kind: 'absent'};
}

/**
 * Asks whether to install Docker again when it is already at `dockerPath`: S142 with the path as its detail, and Reinstall
 * as the primary button beside Cancel. Anything but Reinstall, a dismissed dialog too, ends the command.
 */
export async function askReinstall(
  ports: ReinstallPorts,
  dockerPath: string,
): Promise<'reinstall' | 'cancel'> {
  const reinstall = ports.translate(EXISTING_DOCKER_TEMPLATES.S288);
  const pressed = await ports.question(
    ports.translate(EXISTING_DOCKER_TEMPLATES.S142),
    filled(ports.translate, EXISTING_DOCKER_TEMPLATES.S269, [dockerPath]),
    [reinstall, ports.translate(EXISTING_DOCKER_TEMPLATES.Cancel)],
  );
  return pressed === reinstall ? 'reinstall' : 'cancel';
}
