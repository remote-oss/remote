/**
 * @fileoverview The session check of a window that lost its transport (card #2751, F-2505 AC-25's second half): the
 * shared `ssh` carries every window of a host, so a window whose own connection broke while the host answers must
 * not end the session for the others.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedWithin,
  connectionLog,
  onHostAs,
  openWindow,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {resolvedCount} from '../windows/config-keywords-support.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {connectedIndicator, statusItem} from '../windows/renderer.ts';
import {keepingSettings, PLATFORMS} from '../windows/tunnel-support.ts';
import {
  clientSocketCommand,
  clientSocketsOf,
} from '../windows/client-sockets.ts';
import {clientProcesses} from '../windows/host-processes.ts';
import {commandArgumentsOf, runsProgram} from '../windows/process-table.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';

const execFileAsync = promisify(execFile);

/** The process ids of the runner's `ssh` that holds the host's SOCKS forward, which the connection helper started. */
function sharedSshIds(): number[] {
  return clientProcesses()
    .filter(each => {
      const argv = commandArgumentsOf(each.commandLine);
      const forward = argv.indexOf('-D');
      return (
        runsProgram(argv[0] ?? '', 'ssh') &&
        forward > 0 &&
        (argv[forward + 1] ?? '').startsWith('127.0.0.1')
      );
    })
    .map(each => Number(each.processId))
    .sort((left, right) => left - right);
}

/** A connection the host's sshd session opened for a forwarded channel: its source port and the process that holds it. */
interface Channel {
  port: number;
  owner: string;
}

/**
 * The host's established connections that its sshd session opened for forwarded channels, by source port, read inside
 * the host container as root with every capability: `ss` names the process of another user's socket only with
 * CAP_SYS_PTRACE, which a plain exec lacks, and the channels are the user's `sshd-session`'s. Only that owner's sockets
 * are kept, so the server's own ends are never among them; the sshd session's own socket is the one on port 22.
 */
async function forwardedChannels(): Promise<Channel[]> {
  const command = clientSocketCommand('linux');
  const {stdout: output} = await execFileAsync('docker', [
    'exec',
    '--privileged',
    '--user',
    'root',
    variable('HARNESS_CONTAINER'),
    command.program,
    ...command.programArguments,
  ]);
  return clientSocketsOf(output, command, 'linux')
    .filter(
      socket =>
        socket.state === 'established' &&
        socket.program === 'sshd-session' &&
        socket.localPort !== 22,
    )
    .map(socket => ({port: socket.localPort, owner: socket.program}))
    .sort((left, right) => left.port - right.port);
}

/**
 * Resets the host's connections from `ports`, the forwarded channels of one window, as a broken transport of that
 * window alone does: `ss -K` inside the host container as root, which the container's NET_ADMIN allows, on every
 * client (athena's ruling on #5197, Q5).
 */
async function resetForwarded(ports: readonly number[]): Promise<void> {
  if (ports.length === 0) {
    throw new Error(
      "the host's sshd held no channel of the first window to reset: the row reads them with `ss -tanpH` in the host container",
    );
  }
  try {
    await onHostAs(
      'root',
      'ss',
      '-K',
      '-tn',
      'state',
      'established',
      `( ${ports.map(port => `sport = :${String(port)}`).join(' or ')} )`,
    );
  } catch (caught) {
    throw new Error(
      `the row needs a kernel that lets ss reset sockets, and \`ss -K\` in the host container failed: ${String(caught)}`,
      {cause: caught},
    );
  }
}

describe('the session check of a window that lost its transport (card #2751)', function () {
  this.timeout(300_000);

  beforeEach(closeAllButLocal);

  it('F-2505 AC-25 (c2751-one-window): when one window of a host loses its own connection while the host answers, its reconnection finds the shared session alive, ends nothing and the other window stays connected on the same ssh', async function () {
    skipWhereNoLocalServer(this);
    await keepingSettings(async () => {
      await userSettings({...PLATFORMS});
      const first = 'c2751-a';
      const second = 'c2751-b';
      await openWindow('harness', first);
      await connectedWithin(first, 90_000);
      // The host's channels of the first window alone, read before the second opens any.
      const firstChannels = await forwardedChannels();
      const firstPorts = firstChannels.map(channel => channel.port);
      await openWindow('harness', second);
      await connectedWithin(second, 90_000);
      await connectedIndicator(second);
      const secondPorts = (await forwardedChannels())
        .map(channel => channel.port)
        .filter(port => !firstPorts.includes(port));
      const before = sharedSshIds();
      const resolved = resolvedCount('harness');
      const mark = connectionLog().length;
      await resetForwarded(firstPorts);
      const afterReset = (await forwardedChannels()).map(
        channel => channel.port,
      );
      await waitFor(
        'the first window to reconnect',
        () => resolvedCount('harness') > resolved,
        120_000,
      );
      const lines = connectionLog().slice(mark);
      const indicator = (await statusItem(second, 'status.host')).text;
      const after = sharedSshIds();
      await closeWindow(second);
      await closeWindow(first);
      deepStrictEqual(
        {
          checks: lines.filter(line =>
            line.startsWith('the held connection was checked'),
          ),
          reconnections: lines.filter(line => line.includes('reconnection'))
            .length,
          indicator,
          sameSsh: after.join() === before.join(),
          oneSsh: before.length,
          // A reset that hit both windows, or neither, fails here: the first window had channels and they ended, and
          // the second window's, from other ports, stayed.
          reset: {
            firstHad: firstPorts.length > 0,
            sshdSessionOnly: firstChannels.every(
              channel => channel.owner === 'sshd-session',
            ),
            secondHad: secondPorts.length > 0,
            firstEnded: firstPorts.every(port => !afterReset.includes(port)),
            secondStayed: secondPorts.every(port => afterReset.includes(port)),
          },
        },
        {
          checks: ['the held connection was checked: its session answers'],
          reconnections: 1,
          indicator: 'SSH: harness',
          sameSsh: true,
          oneSsh: 1,
          reset: {
            firstHad: true,
            sshdSessionOnly: true,
            secondHad: true,
            firstEnded: true,
            secondStayed: true,
          },
        },
      );
    });
  });
});
