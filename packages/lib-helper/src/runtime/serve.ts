/**
 * @fileoverview The helper side: listens on the endpoint, grants a lease to each client that says hello with the
 * record's nonce, until it has committed to ending, when it answers `ending`, answers requests through the consumer's handler, and ends by its policy or on a stop.
 */

import {EventEmitter, once} from 'node:events';
import type {EndpointConnection, EndpointPort} from '../endpoint/protocol.ts';
import {
  type HelperMessage,
  type PlainData,
  readClientMessage,
} from '../endpoint/protocol.ts';
import {removeOwnRecord} from '../registry/own-record.ts';
import type {RegistryFilePort} from '../registry/file-port.ts';
import type {EndPolicy} from '../types.ts';
import {
  EndPolicyRunner,
  type PolicyOutcome,
  type Scheduler,
} from './end-policy.ts';
import {LeaseTable} from './leases.ts';

/** What a request handler can do beyond answering: tell every lease something, or only the one that asked. */
export interface RequestContext {
  /** The lease that sent the request. */
  lease: number;
  broadcast(body: PlainData): void;
  /** Tells the lease that sent the request, and no other, something before the reply. */
  notify(body: PlainData): void;
}

/** What a handler can do at any time, not only while it answers a request. */
export interface HelperControl {
  /** Tells every lease something. */
  broadcast(body: PlainData): void;
  /** Ends the helper, as a `stop` from a client does. */
  stop(): void;
}

/** The consumer's part of a helper. */
export interface MessageHandler {
  /** Answers one request; a rejection reaches the client as a failed reply. */
  onRequest(body: PlainData, context: RequestContext): Promise<PlainData>;
  /** Runs the action a delayed-check policy names, before the helper ends. */
  runAction(action: string): Promise<void>;
  /**
   * Whether the handler has work that must finish before the helper may end; consulted each time the end policy's delay
   * runs out. Absent means never pending. The handler bounds its own pending work: `pending()` turns false within the
   * handler's own bound.
   */
  pending?(): boolean;
  /** Called once, before the endpoint listens, with the helper's control. */
  attach?(control: HelperControl): void;
  /**
   * Called after a lease has been granted, once its welcome is sent, and after a lease has closed, with the numbers
   * of the live leases, oldest first.
   */
  onLeasesChanged?(leaseIds: readonly number[]): void;
}

/** Everything a helper needs to serve. */
export interface ServeOptions {
  endpoint: string;
  nonce: string;
  /** The helper's own registry record, which it removes when it ends, before it closes anything. */
  recordFile: string;
  files: Pick<RegistryFilePort, 'read' | 'remove'>;
  payload: Record<string, string | number | boolean>;
  policy: EndPolicy;
  handler: MessageHandler;
  port: EndpointPort;
  clock: () => number;
  scheduler: Scheduler;
  /** How long a new connection may take to say hello before it is closed. */
  helloLimitMilliseconds: number;
  logLine: (line: string) => void;
  /** Where the helper records its leases and its end, when its consumer keeps such a record. */
  traceLine?: (line: string) => void;
}

/** Why the helper ended. */
export type ServeEnd = 'policy' | 'stopped';

function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * Serves until the end policy fires or a client sends stop, then removes its own record and closes every connection and
 * the endpoint, in that order, so that no window reconnects while the old record stands.
 * Throws PolicyError before listening when the policy cannot run.
 */
export async function serve(options: ServeOptions): Promise<ServeEnd> {
  const {handler, logLine} = options;
  const traceLine = options.traceLine ?? ((): void => undefined);
  const table = new LeaseTable(options.clock);
  const connections = new Map<number, EndpointConnection>();
  const ending = new EventEmitter();
  // The one 'end' event carries the outcome as its only argument.
  const ended = once(ending, 'end') as Promise<[PolicyOutcome | 'stopped']>;
  // Set in the turn the policy fires or a stop arrives, with no await between: a hello is answered before it, with a lease
  // that the policy would have seen, or after it, with `ending`.
  let committed = false;
  const refused = new Set<EndpointConnection>();
  function finish(outcome: PolicyOutcome | 'stopped'): void {
    committed = true;
    traceLine(
      outcome === 'stopped'
        ? 'the helper ends: a stop came'
        : 'the helper ends: no lease opened within its end policy',
    );
    ending.emit('end', outcome);
  }
  // The times the end policy's delay ran out with the handler busy, since the last lease opened.
  let deferrals = 0;
  /** Whether the handler has work pending; a handler that cannot say counts as idle. */
  function busyNow(): boolean {
    try {
      return handler.pending?.() === true;
    } catch (caught) {
      logLine(
        `the handler failed to say whether it is busy: ${failureText(caught)}`,
      );
      return false;
    }
  }
  const runner = new EndPolicyRunner(
    options.policy,
    table,
    options.scheduler,
    outcome => {
      finish(outcome);
    },
    busyNow,
    () => {
      deferrals += 1;
      traceLine(
        `the helper stays: its handler has work pending (re-arm ${String(deferrals)})`,
      );
    },
  );
  function broadcast(message: HelperMessage): void {
    for (const connection of connections.values()) {
      connection.send(message);
    }
  }
  table.onChange(event => {
    broadcast({
      type: 'leaseListChanged',
      leases: event.leases.map(lease => lease.leaseId),
    });
  });
  function leasesChanged(): void {
    try {
      handler.onLeasesChanged?.(table.live().map(live => live.leaseId));
    } catch (caught) {
      logLine(`the handler failed on a lease change: ${failureText(caught)}`);
    }
  }
  handler.attach?.({
    broadcast: body => {
      broadcast({type: 'message', body});
    },
    stop: () => {
      finish('stopped');
    },
  });
  function accept(connection: EndpointConnection): void {
    let lease: number | undefined;
    const cancelHello = options.scheduler.setTimer(
      options.helloLimitMilliseconds,
      () => {
        logLine('a connection did not say hello in time');
        connection.close();
      },
    );
    connection.onClose(() => {
      cancelHello();
      refused.delete(connection);
      if (lease !== undefined) {
        connections.delete(lease);
        table.close(lease);
        traceLine(
          `lease ${String(lease)} closed; ${String(table.live().length)} live`,
        );
        leasesChanged();
      }
    });
    connection.onMessage(value => {
      const message = readClientMessage(value);
      if (lease === undefined) {
        if (message?.type !== 'hello' || message.nonce !== options.nonce) {
          logLine('a connection was refused: no hello with the nonce');
          connection.close();
          return;
        }
        cancelHello();
        if (committed) {
          traceLine('a hello was refused: the helper is ending');
          refused.add(connection);
          // A client that does not name `ending` cannot read it: it gets a close and no message, as for no welcome.
          if (message.understands.includes('ending')) {
            connection.send({type: 'ending'} satisfies HelperMessage);
          } else {
            connection.close();
          }
          return;
        }
        const granted = table.open().leaseId;
        deferrals = 0;
        lease = granted;
        traceLine(
          `lease ${String(granted)} opened; ${String(table.live().length)} live`,
        );
        connections.set(granted, connection);
        connection.send({
          type: 'welcome',
          lease: granted,
          leases: table.live().map(live => live.leaseId),
          payload: options.payload,
        } satisfies HelperMessage);
        leasesChanged();
        return;
      }
      if (message?.type === 'stop') {
        finish('stopped');
        return;
      }
      if (message?.type !== 'request') {
        logLine('a message that is not a request was ignored');
        return;
      }
      const {requestId} = message;
      handler
        .onRequest(message.body, {
          lease,
          broadcast: body => {
            broadcast({type: 'message', body});
          },
          notify: body => {
            connection.send({type: 'message', body});
          },
        })
        .then(
          body => {
            connection.send({
              type: 'reply',
              requestId,
              body,
            } satisfies HelperMessage);
          },
          (caught: unknown) => {
            connection.send({
              type: 'failed',
              requestId,
              reason: failureText(caught),
            } satisfies HelperMessage);
          },
        );
    });
  }
  const server = await options.port.listen(options.endpoint, accept);
  const [outcome] = await ended;
  runner.dispose();
  if (outcome !== 'stopped' && outcome.kind === 'runActionThenEnd') {
    await handler.runAction(outcome.action).catch((caught: unknown) => {
      logLine(`the end action failed: ${failureText(caught)}`);
    });
  }
  await removeOwnRecord(options.files, options.recordFile, options.nonce).catch(
    (caught: unknown) => {
      logLine(`the helper's record was not removed: ${failureText(caught)}`);
    },
  );
  for (const connection of [...connections.values(), ...refused]) {
    connection.close();
  }
  await server.close();
  return outcome === 'stopped' ? 'stopped' : 'policy';
}
