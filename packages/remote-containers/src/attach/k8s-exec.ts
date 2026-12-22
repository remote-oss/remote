/**
 * @fileoverview The arguments of the `kubectl exec` that carries a pod window's channel: the context and the namespace
 * pinned in the payload, the pod and the container it names, and the command run in the container. Every member was
 * checked by `k8sTargetOf`; the two that could look like an option are passed in the `--name=value` form besides.
 */

import type {Dialer} from 'lib-forwarding';
import type {EngineHost} from '../engine/engine-host.ts';
import type {ExecCommands} from '../exec/exec-channel.ts';
import {attachedDialer, attachedExecCommands} from './attached-exec.ts';
import type {K8sTarget} from './k8s-payload.ts';

/** `kubectl exec -i` for `target` running `command` in its container, with no terminal. */
export function kubectlExecArguments(
  target: K8sTarget,
  command: readonly string[],
): string[] {
  return [
    'exec',
    '-i',
    `--context=${target.context}`,
    `--namespace=${target.namespace}`,
    target.podname,
    `--container=${target.name}`,
    '--',
    ...command,
  ];
}

/** The commands of the channel of the pod's container. */
export function k8sExecCommands(target: K8sTarget): ExecCommands {
  return attachedExecCommands(
    `${target.namespace}/${target.podname}/${target.name}`,
    command => kubectlExecArguments(target, command),
  );
}

/** The dialer that runs the relay script with the installed server's `node` in the pod's container. */
export function k8sDialer(
  engine: EngineHost,
  target: K8sTarget,
  nodePath: string,
  relayScriptPath: string,
): Dialer {
  return attachedDialer(
    engine,
    command => kubectlExecArguments(target, command),
    nodePath,
    relayScriptPath,
  );
}
