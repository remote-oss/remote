import {deepStrictEqual, strictEqual} from 'node:assert';
import {
  type FakeConnection,
  FakeLocalPort,
} from 'lib-forwarding/testing/fake-network';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {openCliControl} from 'lib-server';
import {fakeCli, type Request} from 'lib-server/testing/fake-cli';
import {
  type CliBridge,
  type CliBridgeLoss,
  openCliBridge,
} from '../../src/cli/cli-bridge.ts';

const PORT = 41234;
const SERVE_PARAMS = {
  commit: 'c1',
  quality: 'insider',
  connectionToken: 'server-token',
  useLocalDownload: false,
};
const TEMPLATE_ERROR =
  'WrappedError(WrappedError { message: "cannot expand ${release} for commit c1 in the download url template", original: "t" })';

/** Lets the control client's decoder and the bridge's callbacks run: one turn of the event loop. */
async function settled(): Promise<void> {
  await new Promise(resolve => {
    setImmediate(resolve);
  });
}

/** A bridge over a fake CLI whose `serve` replies are held until the test answers them. */
async function bridgeOver(
  options: {answer?: 'serving' | 'held' | 'templateError'} = {},
) {
  const answer = options.answer ?? 'serving';
  const peer = fakeCli((request: Request) => {
    if (request.method !== 'serve' || answer === 'held') {
      return [];
    }
    return answer === 'serving'
      ? [{id: request.id, result: {}}]
      : [
          {
            id: null,
            method: 'serverlog',
            params: {line: 'Error installing server: cannot expand', level: 4},
          },
          {id: request.id, error: {code: -1, message: TEMPLATE_ERROR}},
        ];
  });
  const control = openCliControl(peer.stream);
  const local = new FakeLocalPort();
  const clock = new FakeClock();
  const live = new Set<() => void>();
  const losses: CliBridgeLoss[] = [];
  const logLines: string[] = [];
  const firstLines: string[] = [];
  let firstEnds = 0;
  const controlEnded: Array<() => void> = [];
  const bridge: CliBridge = await openCliBridge(
    control,
    SERVE_PARAMS,
    {
      onServeLog: line => logLines.push(line.text),
      onFirstServeLog: line => firstLines.push(line.text),
      onFirstServeEnded: () => {
        firstEnds += 1;
      },
      onControlEnded: listener => controlEnded.push(listener),
    },
    {
      local,
      port: PORT,
      scheduler: {
        setTimer: (milliseconds, callback) => {
          live.add(callback);
          const stop = clock.scheduler().setTimer(milliseconds, () => {
            live.delete(callback);
            callback();
          });
          return () => {
            live.delete(callback);
            stop();
          };
        },
      },
      firstServeMilliseconds: 60_000,
      downloadStallMilliseconds: 30_000,
      laterServeMilliseconds: 5_000,
    },
  );
  bridge.onLost(cause => losses.push(cause));
  return {
    peer,
    local,
    clock,
    liveTimers: () => live.size,
    bridge,
    losses,
    logLines,
    firstLines,
    firstEnds: () => firstEnds,
    controlEnded,
  };
}

/** The `serve` requests the fake CLI got, by socket id. */
function serveSocketIds(requests: readonly Request[]): unknown[] {
  return requests
    .filter(request => request.method === 'serve')
    .map(request => (request.params as {socket_id: number}).socket_id);
}

/** The bodies of the `servermsg` frames the fake CLI got for `socketId`, joined as text. */
function relayedText(requests: readonly Request[], socketId: number): string {
  return requests
    .filter(
      request =>
        request.method === 'servermsg' &&
        (request.params as {i: number}).i === socketId,
    )
    .map(request =>
      new TextDecoder().decode((request.params as {body: Uint8Array}).body),
    )
    .join('');
}

describe("the CLI path's local bridge", () => {
  it('F-2103 5.0 step 5: opening the bridge runs no serve', async () => {
    const {peer} = await bridgeOver();
    deepStrictEqual(serveSocketIds(peer.requests), []);
  });

  it('F-2103 5.0 step 6: the first connection runs serve on socket 0', async () => {
    const {peer, local} = await bridgeOver();
    local.accept(PORT);
    await settled();
    deepStrictEqual(serveSocketIds(peer.requests), [0]);
  });

  it('F-2103 5.0 step 6: serve carries the connection token of the server', async () => {
    const {peer, local} = await bridgeOver();
    local.accept(PORT);
    await settled();
    strictEqual(
      (
        peer.requests.find(request => request.method === 'serve')?.params as {
          connection_token: string;
        }
      ).connection_token,
      'server-token',
    );
  });

  it('§4a: a second connection runs its own serve on socket 1', async () => {
    const {peer, local} = await bridgeOver();
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    deepStrictEqual(serveSocketIds(peer.requests), [0, 1]);
  });

  it('cli-03a: a connection that arrives while the first serve runs waits for it, then runs its own', async () => {
    const {peer, local} = await bridgeOver({answer: 'held'});
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    const first = peer.requests.find(request => request.method === 'serve');
    peer.send({id: first?.id, result: {}});
    await settled();
    deepStrictEqual(serveSocketIds(peer.requests), [0, 1]);
  });

  it('cli-03a: a connection that arrives while the first serve runs is closed when that serve fails', async () => {
    const {peer, local, losses} = await bridgeOver({answer: 'held'});
    local.accept(PORT);
    await settled();
    const second = local.accept(PORT);
    let ended = false;
    second?.onClose(() => {
      ended = true;
    });
    await settled();
    const first = peer.requests.find(request => request.method === 'serve');
    peer.send({id: first?.id, error: {code: -1, message: TEMPLATE_ERROR}});
    await settled();
    deepStrictEqual([ended, losses.length], [true, 1]);
  });

  it('§4a: bytes sent before serve replied reach the CLI in order once it replies', async () => {
    const {peer, local} = await bridgeOver({answer: 'held'});
    const editor = local.accept(PORT);
    editor?.receive(new TextEncoder().encode('one'));
    editor?.receive(new TextEncoder().encode('two'));
    await settled();
    const serve = peer.requests.find(request => request.method === 'serve');
    peer.send({id: serve?.id, result: {}});
    await settled();
    strictEqual(relayedText(peer.requests, 0), 'onetwo');
  });

  it('§4a: bytes after serve reach the CLI as servermsg on their socket', async () => {
    const {peer, local} = await bridgeOver();
    const editor = local.accept(PORT);
    await settled();
    editor?.receive(new TextEncoder().encode('later'));
    strictEqual(relayedText(peer.requests, 0), 'later');
  });

  it('§4a: a servermsg for socket 1 reaches only the second connection', async () => {
    const {peer, local} = await bridgeOver();
    const first = local.accept(PORT);
    await settled();
    const second = local.accept(PORT);
    await settled();
    peer.send({
      id: null,
      method: 'servermsg',
      params: {i: 1, body: new TextEncoder().encode('to-two')},
    });
    await settled();
    deepStrictEqual(
      [first?.sent.length, new TextDecoder().decode(second?.sent[0])],
      [0, 'to-two'],
    );
  });

  it('§4a: serverclose for socket 0 ends the first connection', async () => {
    const {peer, local} = await bridgeOver();
    const editor = local.accept(PORT);
    await settled();
    let ended = false;
    editor?.onClose(() => {
      ended = true;
    });
    peer.send({id: null, method: 'serverclose', params: {i: 0}});
    await settled();
    strictEqual(ended, true);
  });

  /** What socket 0 relayed when its held `serve` replied after `interrupt` ran on the bridge or the connection. */
  async function relayedAfter(
    interrupt: (bridge: CliBridge, editor: FakeConnection | undefined) => void,
  ): Promise<string> {
    const {peer, local, bridge} = await bridgeOver({answer: 'held'});
    const editor = local.accept(PORT);
    editor?.receive(new TextEncoder().encode('early'));
    await settled();
    interrupt(bridge, editor);
    const serve = peer.requests.find(request => request.method === 'serve');
    peer.send({id: serve?.id, result: {}});
    await settled();
    return relayedText(peer.requests, 0);
  }

  it('§4a: a connection closed while its serve runs is not relayed when the serve replies', async () => {
    strictEqual(
      await relayedAfter((bridge, editor) => {
        editor?.close();
      }),
      '',
    );
  });

  it('§4a: a bridge closed while a serve runs relays nothing when the serve replies', async () => {
    strictEqual(
      await relayedAfter(bridge => {
        bridge.close();
      }),
      '',
    );
  });

  it('§4a: a connection the editor closed is no longer relayed', async () => {
    const {peer, local} = await bridgeOver();
    const editor = local.accept(PORT);
    await settled();
    editor?.close();
    peer.send({
      id: null,
      method: 'servermsg',
      params: {i: 0, body: new TextEncoder().encode('late')},
    });
    await settled();
    strictEqual(editor?.sent.length, 0);
  });

  it('F-2103 5.0 step 6: every serverlog line reaches the log', async () => {
    const {local, logLines} = await bridgeOver({answer: 'templateError'});
    local.accept(PORT);
    await settled();
    deepStrictEqual(logLines, ['Error installing server: cannot expand']);
  });

  it("F-2103 5.0 step 6: the first serve's lines reach the download notification", async () => {
    const {local, firstLines} = await bridgeOver({answer: 'templateError'});
    local.accept(PORT);
    await settled();
    deepStrictEqual(firstLines, ['Error installing server: cannot expand']);
  });

  it('F-2103 5.0 step 8: the end of the first serve is told once', async () => {
    const {local, firstEnds} = await bridgeOver();
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    strictEqual(firstEnds(), 1);
  });

  it("F-2103 BR-8: a later serve's lines reach the log and not the download notification", async () => {
    const peer = fakeCli((request: Request) =>
      request.method === 'serve'
        ? [
            ...((request.params as {socket_id: number}).socket_id === 1
              ? [
                  {
                    id: null,
                    method: 'serverlog',
                    params: {line: 'later', level: 2},
                  },
                ]
              : []),
            {id: request.id, result: {}},
          ]
        : [],
    );
    const firstLines: string[] = [];
    const logLines: string[] = [];
    const local = new FakeLocalPort();
    await openCliBridge(
      openCliControl(peer.stream),
      SERVE_PARAMS,
      {
        onServeLog: line => logLines.push(line.text),
        onFirstServeLog: line => firstLines.push(line.text),
        onFirstServeEnded: () => undefined,
        onControlEnded: () => undefined,
      },
      {
        local,
        port: PORT,
        scheduler: new FakeClock().scheduler(),
        firstServeMilliseconds: 60_000,
        downloadStallMilliseconds: 30_000,
        laterServeMilliseconds: 5_000,
      },
    );
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    deepStrictEqual([logLines, firstLines], [['later'], []]);
  });

  it('themis on #431: a first serve that outlasts its bound ends the control connection', async () => {
    const {peer, local, clock} = await bridgeOver({answer: 'held'});
    local.accept(PORT);
    await settled();
    clock.advance(60_000);
    await settled();
    strictEqual(peer.closes(), 1);
  });

  it('themis on #431: the bound running out is a control loss', async () => {
    const {local, clock, losses} = await bridgeOver({answer: 'held'});
    local.accept(PORT);
    await settled();
    clock.advance(60_000);
    await settled();
    deepStrictEqual(losses, [{kind: 'controlClosed'}]);
  });

  it('themis on #431: a later serve has the shorter bound', async () => {
    const {peer, local, clock, losses} = await bridgeOver({answer: 'held'});
    local.accept(PORT);
    await settled();
    const serve = peer.requests.find(request => request.method === 'serve');
    peer.send({id: serve?.id, result: {}});
    await settled();
    local.accept(PORT);
    await settled();
    clock.advance(5_000);
    await settled();
    deepStrictEqual(losses, [{kind: 'controlClosed'}]);
  });

  /** The first loss of a bridge whose first `serve` failed on its template. */
  async function templateLoss(): Promise<CliBridgeLoss | undefined> {
    const {local, losses} = await bridgeOver({answer: 'templateError'});
    local.accept(PORT);
    await settled();
    return losses[0];
  }

  it("athena on #458: a failed serve is a serve failure, with the CLI's error read", async () => {
    const loss = await templateLoss();
    strictEqual(loss?.kind === 'serveFailed' && loss.error.kind, 'template');
  });

  it('athena on #458: a failed serve keeps the error line for the detail', async () => {
    const loss = await templateLoss();
    strictEqual(
      loss?.kind === 'serveFailed' && loss.errorLine,
      'Error installing server: cannot expand',
    );
  });

  it('§6: a failed serve ends the connection that asked for it', async () => {
    const {local} = await bridgeOver({answer: 'templateError'});
    const editor = local.accept(PORT);
    let ended = false;
    editor?.onClose(() => {
      ended = true;
    });
    await settled();
    strictEqual(ended, true);
  });

  it('§6: two failures report one loss', async () => {
    const {local, losses} = await bridgeOver({answer: 'templateError'});
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    strictEqual(losses.length, 1);
  });

  it('§W2: the control connection ending is a control loss', async () => {
    const {controlEnded, losses} = await bridgeOver();
    for (const listener of controlEnded) {
      listener();
    }
    deepStrictEqual(losses, [{kind: 'controlClosed'}]);
  });

  it('§W2: the listener failing is a control loss', async () => {
    const {local, losses} = await bridgeOver();
    local.fail(PORT, 'gone');
    deepStrictEqual(losses, [{kind: 'controlClosed'}]);
  });

  it('§4a: close stops the listener', async () => {
    const {local, bridge} = await bridgeOver();
    bridge.close();
    deepStrictEqual(local.closedPorts, [PORT]);
  });

  it('§4a: close ends the control connection', async () => {
    const {peer, bridge} = await bridgeOver();
    bridge.close();
    strictEqual(peer.closes(), 1);
  });

  it('§4a: close ends every relayed connection', async () => {
    const {local, bridge} = await bridgeOver();
    const editor = local.accept(PORT);
    await settled();
    let ended = false;
    editor?.onClose(() => {
      ended = true;
    });
    bridge.close();
    strictEqual(ended, true);
  });

  it('§4a: after close no loss is reported', async () => {
    const {controlEnded, bridge, losses} = await bridgeOver();
    bridge.close();
    for (const listener of controlEnded) {
      listener();
    }
    deepStrictEqual(losses, []);
  });

  it('§4a: closing twice ends the control connection once', async () => {
    const {peer, bridge} = await bridgeOver();
    bridge.close();
    bridge.close();
    strictEqual(peer.closes(), 1);
  });

  it('contracts S2: the bridge listens on the loopback', async () => {
    const {bridge} = await bridgeOver();
    deepStrictEqual(bridge.address, {host: '127.0.0.1', port: PORT});
  });
});

describe("the CLI path's local bridge: the first serve the connect asks for (ruling-3028-exec-download)", () => {
  it('runs serve on socket 0 and gives serving', async () => {
    const {peer, bridge} = await bridgeOver();
    const served = await bridge.firstServe();
    deepStrictEqual(
      [served, serveSocketIds(peer.requests)],
      [{kind: 'serving'}, [0]],
    );
  });

  it('runs one serve however often it is asked', async () => {
    const {peer, bridge} = await bridgeOver();
    await Promise.all([bridge.firstServe(), bridge.firstServe()]);
    deepStrictEqual(serveSocketIds(peer.requests), [0]);
  });

  it("gives the first connection that serve's socket, with no second serve, and relays its bytes on socket 0", async () => {
    const {peer, local, bridge} = await bridgeOver();
    await bridge.firstServe();
    const editor = local.accept(PORT);
    await settled();
    editor?.receive(new TextEncoder().encode('first'));
    deepStrictEqual(
      [serveSocketIds(peer.requests), relayedText(peer.requests, 0)],
      [[0], 'first'],
    );
  });

  it('gives the second connection a serve of its own, on socket 1', async () => {
    const {peer, local, bridge} = await bridgeOver();
    await bridge.firstServe();
    local.accept(PORT);
    await settled();
    local.accept(PORT);
    await settled();
    deepStrictEqual(serveSocketIds(peer.requests), [0, 1]);
  });

  it('gives a serve the CLI fails as that failure, with its error line', async () => {
    const {bridge} = await bridgeOver({answer: 'templateError'});
    const served = await bridge.firstServe();
    deepStrictEqual(
      served.kind === 'serveFailed'
        ? [served.kind, served.error.kind, served.errorLine]
        : served,
      ['serveFailed', 'template', 'Error installing server: cannot expand'],
    );
  });

  it('gives a serve that outlasts its bound as a control loss', async () => {
    const {bridge, clock} = await bridgeOver({answer: 'held'});
    const served = bridge.firstServe();
    await settled();
    clock.advance(60_000);
    deepStrictEqual(await served, {kind: 'controlClosed'});
  });
});

describe('the first serve that fetches the server, and a download that makes no progress (card #4082)', () => {
  /** What the CLI logs of its download: a `serverlog` line, as the bridge's client reads it. */
  function logged(
    peer: {send(...messages: unknown[]): void},
    line: string,
  ): void {
    peer.send({id: null, method: 'serverlog', params: {line, level: 2}});
  }

  /** The serve's outcome once the bound passes, and whether it had come a millisecond before. */
  async function bound(
    clock: {advance(milliseconds: number): void},
    served: Promise<unknown>,
    early: () => boolean,
  ): Promise<[unknown, boolean]> {
    clock.advance(29_999);
    await settled();
    const beforeBound = early();
    clock.advance(1);
    return [await served, beforeBound];
  }

  it('F-3902 AC-25: a download that makes no progress for the bound is a download stall, only once the bound has passed', async () => {
    const {bridge, clock} = await bridgeOver({answer: 'held'});
    const served = bridge.firstServe({fetching: true});
    let early = false;
    void served.then(() => {
      early = true;
    });
    await settled();
    deepStrictEqual(await bound(clock, served, () => early), [
      {kind: 'downloadStalled'},
      false,
    ]);
  });

  it('F-3902 AC-25: each line that shows or moves the download starts the bound again', async () => {
    const {bridge, clock, peer} = await bridgeOver({answer: 'held'});
    const served = bridge.firstServe({fetching: true});
    let early = false;
    void served.then(() => {
      early = true;
    });
    await settled();
    clock.advance(10_000);
    logged(peer, 'Downloading Insiders server -> /home/a/server.tar.gz');
    await settled();
    clock.advance(10_000);
    logged(peer, 'server download progress: 1/100 (1%)');
    await settled();
    deepStrictEqual(await bound(clock, served, () => early), [
      {kind: 'downloadStalled'},
      false,
    ]);
  });

  it('F-3902 AC-25: the line that holds the progress at 100 % ends the watch: the serve then has only its own bound', async () => {
    const {bridge, clock, peer} = await bridgeOver({answer: 'held'});
    const served = bridge.firstServe({fetching: true});
    await settled();
    clock.advance(10_000);
    logged(peer, 'Starting server...');
    await settled();
    clock.advance(49_999);
    await settled();
    clock.advance(1);
    deepStrictEqual(await served, {kind: 'controlClosed'});
  });

  it('F-3902 AC-25: a serve that is not to fetch the server is not given up for want of progress', async () => {
    const {bridge, clock} = await bridgeOver({answer: 'held'});
    const served = bridge.firstServe({fetching: false});
    await settled();
    clock.advance(59_999);
    await settled();
    clock.advance(1);
    deepStrictEqual(await served, {kind: 'controlClosed'});
  });

  it('F-3902 AC-25: a serve that ends in time leaves no bound running', async () => {
    const {bridge, clock, liveTimers} = await bridgeOver();
    const served = await bridge.firstServe({fetching: true});
    const left = liveTimers();
    clock.advance(120_000);
    await settled();
    deepStrictEqual([served, left], [{kind: 'serving'}, 0]);
  });
});
