/**
 * @fileoverview The `ssh-agent` relay kind (F-1003): a stream of the container's socket is piped to the agent of the
 * process that starts the editor, which is its `SSH_AUTH_SOCK`, or on Windows the agent's default named pipe. The host
 * end connects when a stream opens, so a dead or absent agent shows on first use only (F-1003 BR-5, 7.E3). Bytes are
 * never logged: the log names the paths, and a failure.
 */

import type {Logger} from 'lib-log';
import type {RelayKind} from './relay-host.ts';
import type {HostEnd} from './relay-session.ts';

/** The variable that carries the relay socket's path into the container, and the agent's own on this machine. */
export const AGENT_VARIABLE = 'SSH_AUTH_SOCK';

/** The variable that lists the container-side socket paths, a JSON array whose first entry is the agent relay's. */
export const SOCKETS_VARIABLE = 'REMOTE_CONTAINERS_SOCKETS';

/** The Windows ssh-agent service's named pipe (ADR-0013). */
export const WINDOWS_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent';

/** A connection to the agent: what a stream needs of it. */
export interface AgentConnection {
  write(bytes: Uint8Array): boolean;
  onData(listener: (bytes: Uint8Array) => void): void;
  onDrain(listener: () => void): void;
  onClose(listener: () => void): void;
  destroy(): void;
}

/** What the agent relay needs of this machine. */
export interface AgentRelayDependencies {
  logger: Logger;
  /** The platform this machine runs, as Node names it. */
  platform: string;
  /** The environment of the process that starts the editor. */
  environment: Readonly<Record<string, string | undefined>>;
  /** Connects to the Unix socket or pipe at `path`; it rejects when nothing accepts there or the signal aborts. */
  connect(path: string, cancellation: AbortSignal): Promise<AgentConnection>;
}

/**
 * Where the host's agent is: the process's `SSH_AUTH_SOCK` when it holds a value, else on Windows the service's pipe.
 * A variable that is set and empty is no agent, and so is one that is absent anywhere but on Windows.
 */
export function hostAgentPath(
  environment: Readonly<Record<string, string | undefined>>,
  platform: string,
): string | undefined {
  const value = environment[AGENT_VARIABLE];
  if (value !== undefined) {
    return value === '' ? undefined : value;
  }
  return platform === 'win32' ? WINDOWS_AGENT_PIPE : undefined;
}

/** A stream's host end over an agent connection. */
function agentEnd(connection: AgentConnection): HostEnd {
  return {
    write: bytes => connection.write(bytes),
    onData: listener => {
      connection.onData(listener);
    },
    onDrain: listener => {
      connection.onDrain(listener);
    },
    onClose: listener => {
      connection.onClose(listener);
    },
    end: () => {
      connection.destroy();
    },
  };
}

/** The `ssh-agent` kind: its streams reach the host's agent, and one with none to reach fails its connect. */
export function agentRelayKind(
  dependencies: AgentRelayDependencies,
): RelayKind {
  return {
    kind: 'ssh-agent',
    variable: AGENT_VARIABLE,
    connect: async cancellation => {
      const path = hostAgentPath(
        dependencies.environment,
        dependencies.platform,
      );
      if (path === undefined) {
        throw new Error('there is no SSH agent on this machine');
      }
      try {
        return agentEnd(await dependencies.connect(path, cancellation));
      } catch (error) {
        dependencies.logger.info(
          `the SSH agent at ${path} did not accept a connection`,
        );
        throw error;
      }
    },
  };
}

/**
 * The variables of a started relay host for the container: `SSH_AUTH_SOCK` only when the host has an agent to name
 * (F-1003 6.1 step 3, where it's unset), and `REMOTE_CONTAINERS_SOCKETS` always, as a JSON array whose first entry is
 * the relay's path (5.0 step 3). The socket exists either way (AC-8).
 */
export function agentVariablesOf(
  variables: Readonly<Record<string, string>>,
  hostHasAgent: boolean,
): Record<string, string> {
  const {[AGENT_VARIABLE]: path, ...others} = variables;
  if (path === undefined) {
    return {...variables};
  }
  return {
    ...others,
    ...(hostHasAgent ? {[AGENT_VARIABLE]: path} : {}),
    [SOCKETS_VARIABLE]: JSON.stringify([path]),
  };
}
