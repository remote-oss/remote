/**
 * @fileoverview The host end of the `ipc` relay kind: the container's helper sends one JSON line
 * `{tool, operation, input}` and this end answers one JSON line `{stdout, stderr}` (and `status` for a Docker request)
 * and closes. A request with no `tool` is Git's. A Git operation runs on this machine as the host's own `git credential`
 * against its current Git configuration, so a request is answered as the host would answer it; a Docker operation is
 * answered from the host's Docker configuration (`docker-credential-relay.ts`). Payloads are never logged: the log names
 * the operation and, for a failure, how it ended.
 */

import type {Logger} from 'lib-log';
import type {RelayKind} from './relay-host.ts';
import type {HostEnd} from './relay-session.ts';

/** The variable that carries the `ipc` socket's path into the container. */
export const IPC_VARIABLE = 'REMOTE_CONTAINERS_IPC';

/** The operations of `git credential` the container may ask for. */
export type CredentialOperation = 'fill' | 'approve' | 'reject';

/** The subcommands of Docker's credential helper protocol the container may ask for. */
export type DockerOperation = 'get' | 'store' | 'erase' | 'list';

/** What a Docker request may ask: a subcommand of the protocol, or `other` for any subcommand it doesn't have, version and none included. */
export type DockerRequestOperation = DockerOperation | 'other';

/** How the host's `git credential` ended: its exit status (none when it never started or was cut), and its streams. */
export interface CredentialRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** What the host end needs of this machine. */
export interface CredentialRelayDependencies {
  logger: Logger;
  /** Runs `git credential <operation>` on this machine with `input` on its standard input; it never rejects. */
  runCredential(
    operation: CredentialOperation,
    input: string,
    cancellation: AbortSignal,
  ): Promise<CredentialRun>;
  /** Answers Docker's credential helper protocol from the host's Docker configuration; it never rejects. */
  runDockerCredential(
    operation: DockerRequestOperation,
    input: string,
    cancellation: AbortSignal,
  ): Promise<CredentialRun>;
}

/** The most a request may hold before the stream is ended, 1 MiB. */
export const MAX_REQUEST_BYTES = 1024 * 1024;

/** The operations of each tool by name, which is the whole set a request may carry. */
const OPERATIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map<
  string,
  ReadonlySet<string>
>([
  ['git-credential', new Set(['fill', 'approve', 'reject'])],
  ['docker-credential', new Set(['get', 'store', 'erase', 'list', 'other'])],
]);

/** What a request line asks: Git's operation or Docker's, with the input of the helper's standard input. */
type Request =
  | {tool: 'git-credential'; operation: CredentialOperation; input: string}
  | {
      tool: 'docker-credential';
      operation: DockerRequestOperation;
      input: string;
    };

/** The tool, operation and input of a request line, or nothing for a line that isn't one. */
function requestOf(line: string): Request | undefined {
  try {
    const request: unknown = JSON.parse(line);
    if (typeof request !== 'object' || request === null) {
      return undefined;
    }
    const {
      tool = 'git-credential',
      operation,
      input,
    } = request as {
      tool?: unknown;
      operation?: unknown;
      input?: unknown;
    };
    if (
      typeof tool !== 'string' ||
      typeof operation !== 'string' ||
      typeof input !== 'string' ||
      OPERATIONS.get(tool)?.has(operation) !== true
    ) {
      return undefined;
    }
    return tool === 'docker-credential'
      ? {tool, operation: operation as DockerRequestOperation, input}
      : {
          tool: 'git-credential',
          operation: operation as CredentialOperation,
          input,
        };
  } catch {
    return undefined;
  }
}

/** One stream's host end: it waits for the request line, runs it, answers and closes. */
function credentialEnd(dependencies: CredentialRelayDependencies): HostEnd {
  const dataListeners: Array<(bytes: Uint8Array) => void> = [];
  const closeListeners: Array<() => void> = [];
  const cancellation = new AbortController();
  let received = Buffer.alloc(0);
  let finished = false;
  function close(): void {
    if (!finished) {
      finished = true;
      for (const listener of closeListeners) {
        listener();
      }
    }
  }
  async function answer(line: string): Promise<void> {
    const request = requestOf(line);
    if (request === undefined) {
      dependencies.logger.info('a credential request was malformed');
      close();
      return;
    }
    const docker = request.tool === 'docker-credential';
    const result =
      request.tool === 'docker-credential'
        ? await dependencies.runDockerCredential(
            request.operation,
            request.input,
            cancellation.signal,
          )
        : await dependencies.runCredential(
            request.operation,
            request.input,
            cancellation.signal,
          );
    if (finished) {
      return;
    }
    dependencies.logger.info(
      `a ${docker ? 'Docker ' : ''}credential request (${request.operation}) ended with ${result.status === null ? 'no status' : `status ${String(result.status)}`}`,
    );
    const reply = Buffer.from(
      `${JSON.stringify({stdout: result.stdout, stderr: result.stderr, ...(docker ? {status: result.status ?? 1} : {})})}\n`,
    );
    for (const listener of dataListeners) {
      listener(reply);
    }
    close();
  }
  return {
    write: bytes => {
      if (finished || cancellation.signal.aborted) {
        return true;
      }
      received = Buffer.concat([received, bytes]);
      const end = received.indexOf(0x0a);
      if (end >= 0) {
        const line = received.subarray(0, end).toString('utf8');
        received = Buffer.alloc(0);
        void answer(line);
      } else if (received.length > MAX_REQUEST_BYTES) {
        dependencies.logger.info(
          'a credential request was over the size cap and its stream was closed',
        );
        close();
      }
      return true;
    },
    onData: listener => {
      dataListeners.push(listener);
    },
    onDrain: () => undefined,
    onClose: listener => {
      closeListeners.push(listener);
    },
    end: () => {
      finished = true;
      cancellation.abort();
    },
  };
}

/** The `ipc` kind: Git credential requests of the container, answered by this machine's Git. */
export function credentialRelayKind(
  dependencies: CredentialRelayDependencies,
): RelayKind {
  return {
    kind: 'ipc',
    variables: path => ({[IPC_VARIABLE]: path}),
    connect: () => Promise.resolve(credentialEnd(dependencies)),
  };
}
