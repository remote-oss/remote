/**
 * @fileoverview The arguments of the `container exec` that carries an Apple container window's channel: the container
 * named in the payload, interactive and with no terminal, and the command run in it, as the container's own user (no
 * `--user`). The name was checked by `appleTargetOf`, which refuses one that could look like an option.
 */

import type {Dialer} from 'lib-forwarding';
import type {EngineHost} from '../engine/engine-host.ts';
import type {ExecCommands} from '../exec/exec-channel.ts';
import {attachedDialer, attachedExecCommands} from './attached-exec.ts';
import type {AppleContainer} from './apple-containers.ts';

/** `container exec --interactive` for `target` running `command` in it. */
export function containerExecArguments(
  target: AppleContainer,
  command: readonly string[],
): string[] {
  return ['exec', '--interactive', target.name, ...command];
}

/** The commands of the channel of the Apple container. */
export function appleExecCommands(target: AppleContainer): ExecCommands {
  return attachedExecCommands(target.name, command =>
    containerExecArguments(target, command),
  );
}

/** The dialer that runs the relay script with the installed server's `node` in the Apple container. */
export function appleDialer(
  engine: EngineHost,
  target: AppleContainer,
  nodePath: string,
  relayScriptPath: string,
): Dialer {
  return attachedDialer(
    engine,
    command => containerExecArguments(target, command),
    nodePath,
    relayScriptPath,
  );
}
