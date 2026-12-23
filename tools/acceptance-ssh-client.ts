/**
 * @fileoverview The pinned OpenSSH client of the `ssh-newclient` launch. `tools/install-openssh` builds it once into a
 * cache folder named by its version and digest and prints the path of its `ssh`; the launch's Remote - SSH runs it
 * through `remote.SSH.path` and its rows read the same path from HARNESS_SSH_CLIENT, so the product and the rows' own
 * `ssh` calls use one client.
 */

import path from 'node:path';
import type {CommandRunner} from './command-runner.ts';

/** How many of the build's last lines a refusal quotes. */
const BUILD_LINES_QUOTED = 10;

/**
 * The path `tools/install-openssh` under `root` prints last, from a run with `installArguments`; a build that fails
 * refuses with the build's last lines, naming what the caller needs, so a run never goes on with the machine's own program.
 */
function builtPath(
  command: CommandRunner,
  root: string,
  installArguments: string[],
  needs: string,
): string {
  const built = command(
    path.join(root, 'tools', 'install-openssh'),
    installArguments,
  );
  const printed = built.stdout.trim().split('\n').at(-1) ?? '';
  if (built.status !== 0 || printed === '') {
    const lines = built.stderr.trim().split('\n').slice(-BUILD_LINES_QUOTED);
    throw new Error(
      `${needs}, and tools/install-openssh failed (${String(built.status)}): ${lines.join('\n')}`,
    );
  }
  return printed;
}

/**
 * The path of the pinned client's `ssh`, from `tools/install-openssh` under `root`, after a line to `report` with what
 * its `ssh -V` prints. A build that fails refuses the launch with the build's last lines, so a run never goes on with
 * the machine's own client.
 */
export function pinnedSshClient(
  command: CommandRunner,
  root: string,
  report: (line: string) => void,
): string {
  const client = builtPath(
    command,
    root,
    [],
    'the ssh-newclient launch needs the pinned OpenSSH client',
  );
  const version = command(client, ['-V']);
  report(
    `acceptance: the pinned OpenSSH client ${client}: ${(version.stderr || version.stdout).trim()}`,
  );
  return client;
}

/**
 * The path of the pinned server's `sshd`, from `tools/install-openssh --server` under `root`: the release's `sshd`,
 * `ssh-keygen` and, in the libexec folder beside `bin`, the programs `sshd` starts. A row whose SSH host is the machine
 * the run is on starts it as the run's own user.
 */
export function pinnedSshServer(command: CommandRunner, root: string): string {
  return builtPath(
    command,
    root,
    ['--server'],
    'a row whose SSH host is the machine of the run needs the pinned OpenSSH server',
  );
}
