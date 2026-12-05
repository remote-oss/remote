/**
 * @fileoverview The developer command Test Connection: three timed round trips through a shell in the window's
 * container, as the window's resolved user, and three through a shell on the host, each logged with a summary line. It stores nothing and creates no Docker object; a failure is thrown for the editor's own
 * command-error surface to show.
 */

import type {EngineHost} from '../engine/engine-host.ts';
import {
  openShell,
  PROBE_COMMAND,
  PROBE_WORD,
  ROUND_TRIP_BOUND_MILLISECONDS,
  type ShellSession,
} from './shell-session.ts';

/** How many round trips each phase measures. */
const ROUND_TRIPS = 3;

/** What the command needs of the connection the window holds. */
export interface TestedConnection {
  containerId: string;
  /** The engine the connection was made with. */
  engine: EngineHost;
  /** The same host's shell: the program `sh` started where the engine's `docker` is. */
  shell: EngineHost;
  /** The user the window's connection resolved. */
  remoteUser: string;
}

/** What the command reads and writes. */
export interface TestConnectionPorts {
  /** The connection the window holds; nothing when it holds none. */
  held(): TestedConnection | undefined;
  /** The Dev Containers log. */
  info(line: string): void;
  /** The clock, in milliseconds. */
  now(): number;
  /** How long a round trip is waited for, in milliseconds. */
  boundMilliseconds?: number;
}

/** The two phases: the words of the lines each logs. */
interface Phase {
  /** Where the round trips go, as the summary line says. */
  target: 'container' | 'host';
  /** The session's start and stop lines: the container's say so, the host's say nothing. */
  session: string;
  /** The program the session runs, as the log names it. */
  program: string;
}

/** Runs the probe `ROUND_TRIPS` times on `session`, logging each as its nested trace and its summary line. */
async function roundTrips(
  session: ShellSession,
  phase: Phase,
  ports: TestConnectionPorts,
): Promise<void> {
  for (let trip = 1; trip <= ROUND_TRIPS; trip += 1) {
    const began = ports.now();
    ports.info(`Start: Run in container: ${PROBE_COMMAND}`);
    await session.roundTrip();
    ports.info(PROBE_WORD);
    ports.info('');
    const took = ports.now() - began;
    ports.info(`Stop (${String(took)} ms): Run in container: ${PROBE_COMMAND}`);
    ports.info(
      `Roundtrip ${String(trip)} to ${phase.target} took ${String(took)} ms`,
    );
  }
}

/** Closes `session` and logs how long it took. */
async function closed(
  session: ShellSession,
  phase: Phase,
  began: number,
  ports: TestConnectionPorts,
): Promise<void> {
  await session.close();
  ports.info(
    `Stop (${String(ports.now() - began)} ms): ${phase.session}: ${phase.program}`,
  );
}

/**
 * The command: `Not connected.` in the log and nothing else when the window holds no connection; otherwise the
 * container phase, then the host phase. The container shell's closing is not waited for before the host phase starts.
 */
export function testConnectionOf(
  ports: TestConnectionPorts,
): () => Promise<void> {
  const bound = ports.boundMilliseconds ?? ROUND_TRIP_BOUND_MILLISECONDS;
  return async () => {
    const connection = ports.held();
    if (connection === undefined) {
      ports.info('Not connected.');
      return;
    }
    const cancellation = new AbortController().signal;
    const inContainer: Phase = {
      target: 'container',
      session: 'Run in container',
      program: 'sh',
    };
    const onHost: Phase = {target: 'host', session: 'Run', program: 'sh'};
    const containerBegan = ports.now();
    ports.info(`Start: ${inContainer.session}: ${inContainer.program}`);
    const container = await openShell(
      connection.engine,
      [
        'exec',
        '-i',
        '--user',
        connection.remoteUser,
        connection.containerId,
        'sh',
      ],
      cancellation,
      {roundTripMilliseconds: bound},
    );
    let containerClosing: Promise<void> | undefined;
    try {
      await roundTrips(container, inContainer, ports);
    } finally {
      containerClosing = closed(
        container,
        inContainer,
        containerBegan,
        ports,
      ).catch(() => undefined);
    }
    const hostBegan = ports.now();
    ports.info(`Start: ${onHost.session}: ${onHost.program}`);
    const host = await openShell(connection.shell, [], cancellation, {
      roundTripMilliseconds: bound,
    });
    try {
      await roundTrips(host, onHost, ports);
    } finally {
      await closed(host, onHost, hostBegan, ports);
      await containerClosing;
    }
  };
}
