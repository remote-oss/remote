import {deepStrictEqual} from 'node:assert';
import {x11RelayKindOf} from '../../src/relays/x11-relay.ts';
import type {HostEnd} from '../../src/relays/relay-session.ts';

const NEVER = new AbortController().signal;

/** The message of the failure `attempt` ends in, or that it ended in none. */
async function failureOf(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt;
    return 'no failure';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('the x11 relay kind (F-1008)', () => {
  it('F-1008 AC-1, AC-9, AC-26: the socket is of its own, at the lowest free number in /tmp/.X11-unix', () => {
    const kind = x11RelayKindOf(':0', {
      connect: () => Promise.reject(new Error('unused')),
      unreachable: () => undefined,
    });
    deepStrictEqual(kind.ownPath, '/tmp/.X11-unix/X');
  });

  it('F-1008 AC-1, AC-27: the session’s variables are DISPLAY of the relay’s own number and the socket’s path, and the socket is listed', () => {
    const kind = x11RelayKindOf(':99', {
      connect: () => Promise.reject(new Error('unused')),
      unreachable: () => undefined,
    });
    deepStrictEqual(
      [kind.variables('/tmp/.X11-unix/X3'), kind.listed],
      [
        {DISPLAY: ':3', REMOTE_CONTAINERS_DISPLAY_SOCK: '/tmp/.X11-unix/X3'},
        true,
      ],
    );
  });

  it('F-1008 AC-12: the first failed use tells the user, once, with the host’s display; a later failure tells nothing', async () => {
    const told: string[] = [];
    const kind = x11RelayKindOf(':99', {
      connect: () => Promise.reject(new Error('refused')),
      unreachable: display => told.push(display),
    });
    const failures = [
      await failureOf(kind.connect(NEVER)),
      await failureOf(kind.connect(NEVER)),
    ];
    deepStrictEqual([failures, told], [['refused', 'refused'], [':99']]);
  });

  it('F-1008 AC-12: a display that names no server fails the same way, and a connection that works tells nothing', async () => {
    const told: string[] = [];
    const end: HostEnd = {
      write: () => true,
      onData: () => undefined,
      onDrain: () => undefined,
      onClose: () => undefined,
      end: () => undefined,
    };
    const broken = x11RelayKindOf('garbage', {
      connect: () => Promise.resolve(end),
      unreachable: display => told.push(display),
    });
    const working = x11RelayKindOf(':0', {
      connect: () => Promise.resolve(end),
      unreachable: display => told.push(display),
    });
    deepStrictEqual(
      [
        await failureOf(broken.connect(NEVER)),
        (await working.connect(NEVER)) === end,
        told,
      ],
      ['the display garbage names no X server', true, ['garbage']],
    );
  });

  it('a use that was cancelled is no failed use', async () => {
    const told: string[] = [];
    const kind = x11RelayKindOf(':0', {
      connect: () => Promise.reject(new Error('cancelled')),
      unreachable: display => told.push(display),
    });
    const cancelled = new AbortController();
    cancelled.abort();
    deepStrictEqual(
      [await failureOf(kind.connect(cancelled.signal)), told],
      ['cancelled', []],
    );
  });
});
