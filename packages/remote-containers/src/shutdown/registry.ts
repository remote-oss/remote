/**
 * @fileoverview The registry of the shutdown helper: the connections that windows have told it about, and what each
 * one's end owes its container. A connection ends once, by a leave or by the close of the lease that registered it;
 * ten seconds later the container is stopped when no other live connection uses it. A connection that ends before its
 * container is known looks the container up by its labels instead. Everything the helper does is on its own log, and
 * nothing is shown.
 */

import {DOCKER_TIMEOUT_MILLISECONDS, type DockerResult} from './docker-run.ts';
import {
  type ComposeMembership,
  type ContainerIdentity,
  type EngineCoordinates,
  identityFilters,
  identityLabel,
  sameIdentity,
  type ShutdownReply,
  type ShutdownRequest,
} from './protocol.ts';

/** How long the check waits after a connection ends, in milliseconds: fixed, not a setting. */
export const CHECK_MILLISECONDS = 10_000;

/** How many times a lookup for a container that was not known looks, ten seconds apart: 120 seconds in all. */
export const LOOKUP_ATTEMPTS = 12;

/** What the registry needs of the world; the program passes the real ones and the rows fake ones. */
export interface RegistryPorts {
  /** Runs `docker` with `argv` against the engine; it always resolves. */
  runDocker(
    engine: EngineCoordinates,
    argv: readonly string[],
  ): Promise<DockerResult>;
  /** Runs `callback` once after `milliseconds`; the result cancels it. */
  setTimer(milliseconds: number, callback: () => void): () => void;
  /** A problem: a run that failed, a request that was refused. */
  logLine(line: string): void;
  /** A decision: a connection registered, held a container, ended, and what its check did. */
  logDecision(line: string): void;
}

/** The registry's decisions; each request method answers as the helper replies. */
export interface ShutdownRegistry {
  /**
   * Records the connection `request` names, held by lease `leaseId`, and answers at once, or once a stop already
   * running for a container of its identity has ended: the connect then finds that container stopped, not stopping.
   */
  register(
    leaseId: number,
    request: Extract<ShutdownRequest, {type: 'register'}>,
  ): ShutdownReply | Promise<ShutdownReply>;
  /** Records the Compose project the connection started, before its services are. */
  setCompose(
    request: Extract<ShutdownRequest, {type: 'compose'}>,
  ): ShutdownReply;
  /** Records the container of a connection and the action its recorded value gives. */
  setContainer(
    request: Extract<ShutdownRequest, {type: 'container'}>,
  ): ShutdownReply;
  /** Ends the connection: the window left its container without the lease closing. */
  leave(request: Extract<ShutdownRequest, {type: 'leave'}>): ShutdownReply;
  /** Records that the connection's connect failed: it no longer counts, and owns nothing when it named no container. */
  fail(request: Extract<ShutdownRequest, {type: 'failed'}>): ShutdownReply;
  /** Ends every live connection whose lease is not among `liveLeases`. */
  leasesChanged(liveLeases: readonly number[]): void;
  /** Whether a check or lookup is pending. */
  pending(): boolean;
  /** Resolves when no check or lookup is pending. */
  drain(): Promise<void>;
}

/**
 * How long a hand-over holds its container after its window's lease ended: as long as the reloaded window's connect
 * waits for its own register's answer.
 */
export const HANDOVER_MILLISECONDS = 38_000;

/** What the registry knows of one connection. */
interface Connection {
  connectionId: string;
  /** A window about to reload into the container announced it: it holds the container until the reload registers. */
  handover: boolean;
  /**
   * For a hand-over: the checks it held, by the connection whose check each is. A hand-over that goes with no reloaded
   * window taking it over runs them again, so that what it held is stopped as it would have been.
   */
  heldChecks: Map<string, () => Promise<void>>;
  leaseId: number;
  identity: ContainerIdentity;
  engine: EngineCoordinates;
  compose: ComposeMembership | undefined;
  containerId: string | undefined;
  action: 'stop' | 'none' | undefined;
  /** Whether the connection's end stops the container, unless it is in use. */
  owning: boolean;
  /** Whether its connect failed: it then holds nothing for any check. */
  failed: boolean;
  live: boolean;
  /**
   * Whether the connection's window closed or reloaded and its own check, which may stop the container, has not run yet:
   * it still holds the container for an earlier connection's check, so the last window to go decides. A window that left
   * its container (a failed or lost window), and a connection whose end stops nothing, never hold it.
   */
  ending: boolean;
}

const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';

/** The engine a connection used, as one text: connections to the same engine give the same one. */
function engineKeyOf(engine: EngineCoordinates): string {
  return JSON.stringify([
    engine.dockerPath,
    Object.entries(engine.environment).sort(),
  ]);
}

/** The registry over `ports`. */
export function createShutdownRegistry(ports: RegistryPorts): ShutdownRegistry {
  const connections = new Map<string, Connection>();
  // The services that a close left running because a connection used them, by engine and project, for the helper's life.
  const skipped = new Map<string, Set<string>>();
  const pending = new Set<Promise<void>>();
  // The stops running now, each with the identity of the connection whose check started it.
  const stopping = new Set<{
    identity: ContainerIdentity;
    done: Promise<void>;
  }>();
  const unknown: ShutdownReply = {
    accepted: false,
    problem: 'unknown connection',
  };

  /** Runs `work` after `milliseconds`, and keeps it pending until it is done. */
  function later(
    milliseconds: number,
    work: () => Promise<void>,
  ): Promise<void> {
    const obligation = new Promise<void>(resolve => {
      ports.setTimer(milliseconds, () => {
        pending.delete(obligation);
        void work().then(resolve);
      });
    });
    pending.add(obligation);
    void obligation.then(() => {
      pending.delete(obligation);
    });
    return obligation;
  }

  /** Whether `other` holds what it uses: it is live, or its window closed or reloaded and its own check is still to come. */
  function holds(other: Connection): boolean {
    return !other.failed && (other.live || other.ending);
  }

  /**
   * Runs `docker` with `argv` for `connection`, and says so when the run was killed for taking too long, with `ending`
   * after the line when the run's work ends there.
   */
  async function run(
    connection: Connection,
    argv: readonly string[],
    ending = '',
  ): Promise<DockerResult> {
    const result = await ports.runDocker(connection.engine, argv);
    if (result.timedOut === true) {
      ports.logLine(
        `docker ${argv[0] ?? ''} timed out after ${String(DOCKER_TIMEOUT_MILLISECONDS / 1000)} s${ending}`,
      );
    }
    return result;
  }

  /** Whether the container is paused, which a check leaves as it is; a failed read counts as not paused. */
  async function isPaused(
    connection: Connection,
    containerId: string,
  ): Promise<boolean> {
    const result = await run(connection, [
      'inspect',
      '-f',
      '{{.State.Status}}',
      containerId,
    ]);
    if (result.status !== 0 || result.stdout.trim() !== 'paused') {
      return false;
    }
    ports.logLine(`container ${containerId} is paused and stays as it is`);
    return true;
  }

  /** Another live connection that holds the container, by its id or by the identity it is for; none when none does. */
  function holderOf(
    connection: Connection,
    containerId: string,
  ): Connection | undefined {
    return [...connections.values()].find(
      other =>
        other !== connection &&
        holds(other) &&
        (other.containerId === containerId ||
          sameIdentity(other.identity, connection.identity)),
    );
  }

  /** Stops the container unless another live connection holds it. */
  async function stopUnused(
    connection: Connection,
    containerId: string,
  ): Promise<void> {
    const holder = holderOf(connection, containerId);
    if (holder !== undefined) {
      if (holder.handover) {
        holder.heldChecks.set(connection.connectionId, () =>
          stopUnused(connection, containerId),
        );
      }
      ports.logLine(`container ${containerId} is in use and stays running`);
      ports.logDecision(
        `the check of connection ${connection.connectionId}: container ${containerId} is held by connection ${holder.connectionId}`,
      );
      return;
    }
    // The state read belongs to the stop, so a register for the identity that comes during it waits for its end.
    const done = isPaused(connection, containerId).then(async paused => {
      if (paused) {
        return;
      }
      ports.logDecision(
        `the check of connection ${connection.connectionId} stops container ${containerId}`,
      );
      const result = await run(connection, ['stop', containerId]);
      if (result.status !== 0 && result.timedOut !== true) {
        ports.logLine(
          `docker stop ${containerId} failed with status ${String(result.status)}`,
        );
      }
      ports.logDecision(`the stop of container ${containerId} ended`);
    });
    const stop = {identity: connection.identity, done};
    stopping.add(stop);
    try {
      await done;
    } finally {
      stopping.delete(stop);
    }
  }

  /** Whether another live connection of the project holds the service's container, by its id or by naming the service. */
  function composeHolderOf(
    connection: Connection,
    compose: ComposeMembership,
    container: {id: string; service: string},
  ): Connection | undefined {
    const key = engineKeyOf(connection.engine);
    return [...connections.values()].find(
      other =>
        other !== connection &&
        holds(other) &&
        (other.containerId === container.id ||
          (engineKeyOf(other.engine) === key &&
            (sameIdentity(other.identity, connection.identity) ||
              (other.compose?.project === compose.project &&
                other.compose.scope.includes(container.service))))),
    );
  }

  /** The running containers of the project, each with its service; undefined when the engine did not answer. */
  async function runningOfProject(
    connection: Connection,
    project: string,
  ): Promise<Array<{id: string; service: string}> | undefined> {
    // The whole ids: the windows tell the helper the ids Docker gives in full, and `docker ps` shortens them without this.
    const result = await run(connection, [
      'ps',
      '--no-trunc',
      '--filter',
      `label=${PROJECT_LABEL}=${project}`,
      '--format',
      `{{.ID}}\t{{.Label "${SERVICE_LABEL}"}}`,
    ]);
    if (result.status !== 0) {
      if (result.timedOut !== true) {
        ports.logLine(
          `docker ps for the project ${project} failed with status ${String(result.status)}`,
        );
      }
      return undefined;
    }
    return result.stdout
      .split('\n')
      .map(line => line.split('\t'))
      .filter(
        ([container, service]) => container !== '' && service !== undefined,
      )
      .map(([container = '', service = '']) => ({id: container, service}));
  }

  /** Whether no other live connection of the instance has a configuration of the project on the same engine. */
  function lastOfProject(
    connection: Connection,
    compose: ComposeMembership,
  ): boolean {
    const key = engineKeyOf(connection.engine);
    return ![...connections.values()].some(
      other =>
        other !== connection &&
        holds(other) &&
        engineKeyOf(other.engine) === key &&
        (sameIdentity(other.identity, connection.identity) ||
          other.compose?.project === compose.project),
    );
  }

  /**
   * Kills the running containers of the connection's scope that no other live connection uses, and at the last close of
   * the project those of the services that earlier closes left running. A container another live connection uses stays
   * running and is remembered, the primary service's too. A failure is one line and is not retried.
   */
  async function stopComposeScope(
    connection: Connection,
    compose: ComposeMembership,
  ): Promise<void> {
    const running = await runningOfProject(connection, compose.project);
    if (running === undefined) {
      return;
    }
    const memory = `${engineKeyOf(connection.engine)} ${compose.project}`;
    const remembered = skipped.get(memory) ?? new Set<string>();
    const last = lastOfProject(connection, compose);
    for (const container of running) {
      const inScope = compose.scope.includes(container.service);
      if (!inScope && !(last && remembered.has(container.service))) {
        continue;
      }
      const holder = composeHolderOf(connection, compose, container);
      if (holder !== undefined) {
        if (holder.handover) {
          holder.heldChecks.set(connection.connectionId, () =>
            stopComposeScope(connection, compose),
          );
        }
        ports.logLine(
          `container ${container.id} of ${container.service} is in use and stays running`,
        );
        remembered.add(container.service);
        continue;
      }
      if (await isPaused(connection, container.id)) {
        continue;
      }
      const result = await run(connection, ['kill', container.id]);
      if (result.status === 0) {
        remembered.delete(container.service);
      } else if (result.timedOut !== true) {
        ports.logLine(
          `docker kill ${container.id} failed with status ${String(result.status)}`,
        );
      }
    }
    skipped.set(memory, remembered);
  }

  /** Looks for the running container of the connection's identity; looks again until it gives up. */
  async function lookUp(
    connection: Connection,
    attempt: number,
  ): Promise<void> {
    // The whole id: another window tells the helper the whole ids of its container, and it is compared with this one.
    const result = await run(
      connection,
      ['ps', '-q', '--no-trunc', ...identityFilters(connection.identity)],
      '; the lookup ends',
    );
    if (result.status !== 0) {
      if (result.timedOut !== true) {
        ports.logLine(
          `docker ps failed with status ${String(result.status)}; the lookup ends`,
        );
      }
      return;
    }
    const [found] = result.stdout
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '');
    if (found !== undefined) {
      await stopUnused(connection, found);
      return;
    }
    if (attempt >= LOOKUP_ATTEMPTS) {
      ports.logLine(
        `no running container for ${identityLabel(connection.identity)}; the lookup ends`,
      );
      return;
    }
    await later(CHECK_MILLISECONDS, () => lookUp(connection, attempt + 1));
  }

  /** Runs again, as pending work, each check the hand-over `handover` held, now that it went with no reload taking it over. */
  function checkAgain(handover: Connection): void {
    for (const [checkedId, check] of handover.heldChecks) {
      ports.logDecision(
        `the check of connection ${checkedId} runs again: the hand-over of connection ${handover.connectionId} that held it went`,
      );
      void later(0, check);
    }
  }

  /**
   * Ends a live connection, once, and schedules what its end owes. `closed` is true when its window closed or reloaded;
   * a connection whose end may stop the container then holds it until its own check runs.
   */
  function end(connection: Connection, closed: boolean): void {
    if (!connection.live) {
      return;
    }
    connection.live = false;
    if (connection.handover && !closed) {
      connections.delete(connection.connectionId);
      ports.logDecision(
        `the hand-over of connection ${connection.connectionId} was taken back`,
      );
      checkAgain(connection);
      return;
    }
    if (connection.handover) {
      connection.ending = true;
      ports.logDecision(
        `the hand-over of connection ${connection.connectionId} holds its container for ${String(HANDOVER_MILLISECONDS / 1000)} s, until the reloaded window registers`,
      );
      // Not a pending obligation: a helper that ends drops the hand-over with everything else it holds.
      ports.setTimer(HANDOVER_MILLISECONDS, () => {
        if (connections.get(connection.connectionId) === connection) {
          connections.delete(connection.connectionId);
          ports.logDecision(
            `the hand-over of connection ${connection.connectionId} expired`,
          );
          checkAgain(connection);
        }
      });
      return;
    }
    if (!connection.owning || connection.action === 'none') {
      ports.logDecision(
        `connection ${connection.connectionId} ended, and its end stops nothing`,
      );
      return;
    }
    ports.logDecision(
      `connection ${connection.connectionId} ended (${closed ? 'its window closed' : 'it left its container'}); its check runs in ${String(CHECK_MILLISECONDS / 1000)} s`,
    );
    connection.ending = closed;
    /** Runs `work` at the connection's check, once it no longer holds anything. */
    function atCheck(work: () => Promise<void>): void {
      void later(CHECK_MILLISECONDS, () => {
        connection.ending = false;
        return work();
      });
    }
    const {containerId, compose} = connection;
    if (compose !== undefined) {
      atCheck(() => stopComposeScope(connection, compose));
      return;
    }
    atCheck(() =>
      containerId === undefined
        ? lookUp(connection, 1)
        : stopUnused(connection, containerId),
    );
  }

  return {
    register: (leaseId, request) => {
      if (connections.has(request.connectionId)) {
        return {accepted: false, problem: 'connection already registered'};
      }
      if (request.handover !== true) {
        for (const [handedOverId, other] of connections) {
          if (
            other.handover &&
            sameIdentity(other.identity, request.identity)
          ) {
            connections.delete(handedOverId);
            ports.logDecision(
              `connection ${request.connectionId} takes over the hand-over of connection ${handedOverId}`,
            );
          }
        }
      }
      connections.set(request.connectionId, {
        connectionId: request.connectionId,
        handover: request.handover === true,
        heldChecks: new Map(),
        leaseId,
        identity: request.identity,
        engine: request.engine,
        compose: undefined,
        containerId: undefined,
        action: undefined,
        owning: request.owning !== false,
        failed: false,
        live: true,
        ending: false,
      });
      ports.logDecision(
        `connection ${request.connectionId} registered for ${identityLabel(request.identity)} on lease ${String(leaseId)}${request.handover === true ? ', as a hand-over' : ''}`,
      );
      const running = [...stopping].filter(stop =>
        sameIdentity(stop.identity, request.identity),
      );
      if (running.length === 0) {
        return {accepted: true};
      }
      ports.logLine(
        `connection ${request.connectionId} waits for the stop of its container to end`,
      );
      return Promise.all(running.map(stop => stop.done)).then(() => ({
        accepted: true,
      }));
    },
    setCompose: request => {
      const connection = connections.get(request.connectionId);
      if (connection === undefined) {
        return unknown;
      }
      connection.compose = request.compose;
      return {accepted: true};
    },
    setContainer: request => {
      const connection = connections.get(request.connectionId);
      if (connection === undefined) {
        return unknown;
      }
      connection.containerId = request.containerId;
      connection.action = request.action;
      ports.logDecision(
        `connection ${request.connectionId} holds container ${request.containerId}`,
      );
      return {accepted: true};
    },
    leave: request => {
      const connection = connections.get(request.connectionId);
      if (connection === undefined) {
        return unknown;
      }
      end(connection, false);
      return {accepted: true};
    },
    fail: request => {
      const connection = connections.get(request.connectionId);
      if (connection === undefined) {
        return unknown;
      }
      connection.failed = true;
      if (
        connection.containerId === undefined &&
        connection.compose === undefined
      ) {
        connection.owning = false;
        ports.logDecision(
          `connection ${request.connectionId} failed before it named a container; it holds none`,
        );
      } else {
        ports.logDecision(
          `connection ${request.connectionId} failed; it no longer counts, and its end still owes its check`,
        );
      }
      return {accepted: true};
    },
    leasesChanged: liveLeases => {
      for (const connection of connections.values()) {
        if (!liveLeases.includes(connection.leaseId)) {
          end(connection, true);
        }
      }
    },
    pending: () => pending.size > 0,
    drain: async () => {
      while (pending.size > 0) {
        await Promise.all([...pending]);
      }
    },
  };
}
