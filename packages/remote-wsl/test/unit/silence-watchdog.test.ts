import {deepStrictEqual} from 'node:assert';
import type {
  CopyOutcome,
  CopyRequest,
  HostChannel,
  ScriptOutcome,
  ScriptRequest,
} from 'lib-host';
import {
  SILENCE_MILLISECONDS,
  silenceWatched,
} from '../../src/connect/silence-watchdog.ts';

/** A timer that records each arming and cancelling, and fires an armed callback on demand. */
function fakeTimer(): {
  setTimer: (milliseconds: number, callback: () => void) => () => void;
  events: string[];
  fireLast: () => void;
} {
  const events: string[] = [];
  const callbacks: Array<() => void> = [];
  return {
    setTimer: (milliseconds, callback) => {
      events.push(`arm ${String(milliseconds)}`);
      callbacks.push(callback);
      return () => {
        events.push('cancel');
      };
    },
    events,
    fireLast: () => {
      callbacks.at(-1)?.();
    },
  };
}

const REQUEST: ScriptRequest = {
  script: 'true',
  interpreter: 'posixShell',
  environment: {},
  input: {kind: 'text', text: ''},
  cancellation: new AbortController().signal,
};

/** A channel whose script runs end when the row says, and that remembers the request it was given. */
function drivenChannel(): {
  channel: HostChannel;
  seen: ScriptRequest[];
  copies: CopyRequest[];
  write: (line: string) => void;
  settle: (outcome: ScriptOutcome) => void;
} {
  const seen: ScriptRequest[] = [];
  const copies: CopyRequest[] = [];
  const hands: {
    tell: ((line: string) => void) | undefined;
    finish: ((outcome: ScriptOutcome) => void) | undefined;
  } = {tell: undefined, finish: undefined};
  const channel: HostChannel = {
    runScript: (request, onLine) => {
      seen.push(request);
      hands.tell = onLine;
      return new Promise<ScriptOutcome>(resolve => {
        hands.finish = resolve;
      });
    },
    copyToHost: (request): Promise<CopyOutcome> => {
      copies.push(request);
      return Promise.resolve({kind: 'copied'});
    },
    identity: () => 'Ubuntu',
    platformHint: () => 'linux',
    clientPathOnHost: localFile => Promise.resolve(`/mnt/${localFile}`),
  };
  return {
    channel,
    seen,
    copies,
    write: line => {
      hands.tell?.(line);
    },
    settle: outcome => {
      hands.finish?.(outcome);
    },
  };
}

const CANCELLED: ScriptOutcome = {
  kind: 'failed',
  failure: {kind: 'cancelled', detail: 'the script was cancelled'},
};

describe('the silence watchdog of the steps in a distribution', () => {
  it('F-6208 BR-9: a run that writes no line for 90 s has its signal aborted, and ends as a timeout when the channel reports it cancelled', async () => {
    const timer = fakeTimer();
    const driven = drivenChannel();
    const running = silenceWatched(driven.channel, timer.setTimer).runScript(
      REQUEST,
      () => undefined,
    );
    timer.fireLast();
    const aborted = driven.seen[0]?.cancellation.aborted;
    driven.settle(CANCELLED);
    deepStrictEqual(
      [aborted, await running],
      [
        true,
        {
          kind: 'failed',
          failure: {kind: 'timeout', detail: 'no output line for 90 s'},
        },
      ],
    );
  });

  it('F-6208 BR-9: every line cancels the timer and arms it again, each for 90 s, so three lines arm it four times and cancel it three before the run settles', async () => {
    const timer = fakeTimer();
    const driven = drivenChannel();
    const running = silenceWatched(driven.channel, timer.setTimer).runScript(
      REQUEST,
      () => undefined,
    );
    for (const line of ['a', 'b', 'c']) {
      driven.write(line);
    }
    const beforeSettling = [...timer.events];
    driven.settle({kind: 'exited', status: 0});
    await running;
    const armed = `arm ${String(SILENCE_MILLISECONDS)}`;
    deepStrictEqual(beforeSettling, [
      armed,
      'cancel',
      armed,
      'cancel',
      armed,
      'cancel',
      armed,
    ]);
  });

  it('F-6208 BR-9: the lines reach the caller in the order the script wrote them', async () => {
    const driven = drivenChannel();
    const lines: string[] = [];
    const running = silenceWatched(
      driven.channel,
      fakeTimer().setTimer,
    ).runScript(REQUEST, line => {
      lines.push(line);
    });
    for (const line of ['first', 'second', 'third']) {
      driven.write(line);
    }
    driven.settle({kind: 'exited', status: 0});
    await running;
    deepStrictEqual(lines, ['first', 'second', 'third']);
  });

  it('F-6208 BR-9: a run that ends by itself gives the channel’s outcome unchanged and leaves no timer armed', async () => {
    const timer = fakeTimer();
    const driven = drivenChannel();
    const running = silenceWatched(driven.channel, timer.setTimer).runScript(
      REQUEST,
      () => undefined,
    );
    driven.settle({kind: 'exited', status: 3});
    deepStrictEqual(
      [await running, timer.events],
      [
        {kind: 'exited', status: 3},
        [`arm ${String(SILENCE_MILLISECONDS)}`, 'cancel'],
      ],
    );
  });

  it('F-6208 BR-9: a run the caller cancelled gives the channel’s cancelled failure, though the timer fired too', async () => {
    const timer = fakeTimer();
    const driven = drivenChannel();
    const own = new AbortController();
    const running = silenceWatched(driven.channel, timer.setTimer).runScript(
      {...REQUEST, cancellation: own.signal},
      () => undefined,
    );
    own.abort();
    timer.fireLast();
    driven.settle(CANCELLED);
    deepStrictEqual(await running, CANCELLED);
  });

  it('F-6208 BR-9: a copy to the host is the channel’s own, with the request as it came', async () => {
    const driven = drivenChannel();
    const request: CopyRequest = {
      localFile: 'a',
      remotePath: 'b',
      cancellation: REQUEST.cancellation,
    };
    const outcome = await silenceWatched(
      driven.channel,
      fakeTimer().setTimer,
    ).copyToHost(request);
    deepStrictEqual([outcome, driven.copies], [{kind: 'copied'}, [request]]);
  });

  it('F-6208 BR-9: the name, the platform and the direct path of a client file are the channel’s own', async () => {
    const watched = silenceWatched(
      drivenChannel().channel,
      fakeTimer().setTimer,
    );
    deepStrictEqual(
      [
        watched.identity(),
        watched.platformHint(),
        await watched.clientPathOnHost?.('c/file'),
      ],
      ['Ubuntu', 'linux', '/mnt/c/file'],
    );
  });

  it('F-6208 BR-9: a channel that is a class instance keeps its name and platform from its prototype', () => {
    class PrototypeChannel implements HostChannel {
      runScript(): Promise<ScriptOutcome> {
        return Promise.resolve({kind: 'exited', status: 0});
      }
      copyToHost(): Promise<CopyOutcome> {
        return Promise.resolve({kind: 'copied'});
      }
      identity(): string {
        return 'Debian';
      }
      platformHint(): 'linux' {
        return 'linux';
      }
    }
    const watched = silenceWatched(
      new PrototypeChannel(),
      fakeTimer().setTimer,
    );
    deepStrictEqual(
      [watched.identity(), watched.platformHint()],
      ['Debian', 'linux'],
    );
  });
});
