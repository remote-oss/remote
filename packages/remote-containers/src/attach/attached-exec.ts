/**
 * @fileoverview The channel of a window whose container is reached by a program's own `exec` command (`kubectl exec`,
 * `container exec`): what to run in the container, how to end a tree in it, how to unpack an archive into it, and how
 * the server's relay is dialled. The families differ only in the arguments that put a command in the container.
 */

import type {Dialer} from 'lib-forwarding';
import {preludeCommand, TREE_KILL_SCRIPT} from 'lib-host';
import type {EngineHost} from '../engine/engine-host.ts';
import type {ExecCommands} from '../exec/exec-channel.ts';
import {execDialerOver} from '../exec/exec-dialer.ts';

/** The arguments that run `command` in the container, with no terminal. */
export type ExecArguments = (command: readonly string[]) => string[];

/** The commands of the channel of a container: its environment travels in the script, and a lost container is no inspect away. */
export function attachedExecCommands(
  identity: string,
  execArguments: ExecArguments,
): ExecCommands {
  return {
    identity,
    script: (names, count, front) =>
      execArguments(['sh', '-c', front + preludeCommand(count)]),
    treeKill: processId =>
      execArguments([
        'sh',
        '-c',
        TREE_KILL_SCRIPT,
        'tree-kill',
        String(processId),
      ]),
    copy: directory => execArguments(['tar', '-x', '-f', '-', '-C', directory]),
    environment: 'script',
    stopped: () => Promise.resolve(undefined),
  };
}

/** The dialer that runs the relay script with the installed server's `node` in the container. */
export function attachedDialer(
  engine: EngineHost,
  execArguments: ExecArguments,
  nodePath: string,
  relayScriptPath: string,
): Dialer {
  return execDialerOver(engine, port =>
    execArguments([nodePath, relayScriptPath, String(port)]),
  );
}
