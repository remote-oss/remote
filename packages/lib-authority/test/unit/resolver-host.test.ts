import {deepStrictEqual, rejects} from 'node:assert';
import {
  type CancelSource,
  type Connected,
  type ConnectInput,
  type ConnectPhase,
  type Connector,
  type EditorResolver,
  type ExecServerHandle,
  type Failed,
  type FailurePresenter,
  type PresenterOutcome,
  type ProgressRequest,
  type Readiness,
  registerResolver,
  type Registration,
  type ResolverEditor,
  type ResolverHandle,
  type ResolverOptions,
  WSL_RESOLVER_OPTIONS,
} from '../../src/index.ts';

const AUTHORITY = 'ssh-remote+my-alias';

const CONNECTED: Connected = {
  address: {host: '127.0.0.1', port: 4321},
  connectionToken: 'token-value',
  extensionHostEnv: {SSH_AUTH_SOCK: '/tmp/agent'},
  environmentTunnels: [{remotePort: 80}],
  trusted: false,
};

const FAILURE: Failed = {
  kind: 'unreachable',
  reason: {text: 'Could not reach the host.'},
  retryable: false,
  silent: false,
  userAlreadyNotified: false,
  hints: [],
  diagnostics: [],
};

/** An error of the editor, with the way it was made. */
class EditorError extends Error {
  readonly origin: string;

  constructor(origin: string, message: string | undefined) {
    super(message);
    this.origin = origin;
  }
}

/** A connector the test steers: what connect answers, the phases it reports, and what was asked of it. */
class FakeConnector implements Connector {
  answer: Connected | Failed = CONNECTED;
  failure: Error | undefined;
  /** A text thrown as it is, as a connector that throws a non-Error does. */
  thrownText: string | undefined;
  phases: ConnectPhase[] = [];
  inputs: ConnectInput[] = [];
  cancels = 0;
  cancelSources: Array<CancelSource | undefined> = [];
  reveals = 0;
  during: (() => void) | undefined;
  hold: Promise<void> = Promise.resolve();
  protected readonly phaseListeners = new Set<(phase: ConnectPhase) => void>();
  private readonly lostListeners = new Set<() => void>();
  private readonly closedListeners = new Set<() => void>();

  async connect(input: ConnectInput): Promise<Connected | Failed> {
    this.inputs.push(input);
    for (const phase of this.phases) {
      for (const listener of this.phaseListeners) {
        listener(phase);
      }
    }
    this.during?.();
    await this.hold;
    if (this.failure !== undefined) {
      throw this.failure;
    }
    if (this.thrownText !== undefined) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a connector that breaks its contract, on purpose
      throw this.thrownText;
    }
    return this.answer;
  }

  cancel(source?: CancelSource): void {
    this.cancels += 1;
    this.cancelSources.push(source);
  }

  revealDetails(): void {
    this.reveals += 1;
  }

  onPhase(listener: (phase: ConnectPhase) => void): () => void {
    this.phaseListeners.add(listener);
    return () => {
      this.phaseListeners.delete(listener);
    };
  }

  onTransportLost(listener: () => void): () => void {
    this.lostListeners.add(listener);
    return () => {
      this.lostListeners.delete(listener);
    };
  }

  onTransportClosed(listener: () => void): () => void {
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }

  /** Reports `phase` to the host now, as the connector does while its connect is still running. */
  emit(phase: ConnectPhase): void {
    for (const listener of this.phaseListeners) {
      listener(phase);
    }
  }

  listenerCount(): number {
    return (
      this.phaseListeners.size +
      this.lostListeners.size +
      this.closedListeners.size
    );
  }

  lose(): void {
    for (const listener of this.lostListeners) {
      listener();
    }
  }

  close(): void {
    for (const listener of this.closedListeners) {
      listener();
    }
  }
}

/** An editor that records what the host asked of it. */
class FakeEditor implements ResolverEditor {
  registered: Array<{prefix: string; resolver: EditorResolver}> = [];
  refuses = false;
  disposed = 0;
  progressRuns: Array<
    ProgressRequest & {updates: string[]; increments: Array<number | undefined>}
  > = [];
  progressEnded = 0;
  /** What the editor's own closing of the progress waits for after the task has ended. */
  closing: Promise<void> = Promise.resolve();
  /** Whether the editor's progress promise rejects after its task ended. */
  closingFails = false;
  actions: string[] = [];
  timers: Array<{milliseconds: number; callback: () => void; live: boolean}> =
    [];
  readonly progress = {
    withProgress: async <Result>(
      request: ProgressRequest,
      task: (
        update: (title: string, details: boolean, increment?: number) => void,
      ) => Promise<Result>,
    ): Promise<Result> => {
      const entry = {
        ...request,
        updates: [] as string[],
        increments: [] as Array<number | undefined>,
      };
      this.progressRuns.push(entry);
      try {
        return await task((title, details, increment) => {
          entry.updates.push(details ? `${title} (details)` : title);
          entry.increments.push(increment);
        });
      } finally {
        await this.closing;
        this.progressEnded += 1;
        if (this.closingFails) {
          // eslint-disable-next-line no-unsafe-finally -- the editor's own progress rejecting after its task, on purpose
          throw new Error('the editor lost the progress');
        }
      }
    },
  };

  startTimer(milliseconds: number, callback: () => void): () => void {
    const timer = {milliseconds, callback, live: true};
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }

  /** Runs the live timers of `milliseconds`, as if that time had passed. */
  fireTimersOf(milliseconds: number): void {
    for (const timer of this.timers) {
      if (timer.live && timer.milliseconds === milliseconds) {
        timer.live = false;
        timer.callback();
      }
    }
  }

  /** Runs the timers that are still live, as if their time had passed. */
  fireTimers(): void {
    for (const timer of this.timers) {
      if (timer.live) {
        timer.live = false;
        timer.callback();
      }
    }
  }

  registerRemoteAuthorityResolver(
    prefix: string,
    resolver: EditorResolver,
  ): {dispose(): void} {
    if (this.refuses) {
      throw new Error('the editor refused the resolver');
    }
    this.registered.push({prefix, resolver});
    return {
      dispose: () => {
        this.disposed += 1;
      },
    };
  }

  notAvailable(message: string | undefined, handled: boolean): Error {
    return new EditorError(`notAvailable(handled=${String(handled)})`, message);
  }

  temporarilyNotAvailable(message: string | undefined): Error {
    return new EditorError('temporarilyNotAvailable', message);
  }

  windowId(): string {
    return 'window-1';
  }

  workspace: string | undefined = '/home/user/project';

  windowWorkspace(): string | undefined {
    return this.workspace;
  }

  authority: string | undefined;

  windowAuthority(): string | undefined {
    return this.authority;
  }

  reloadWindow(): PromiseLike<unknown> {
    this.actions.push('reload');
    return Promise.resolve(undefined);
  }

  /** Whether the command that closes the remote rejects. */
  closeFails = false;

  closeRemote(): PromiseLike<unknown> {
    this.actions.push('closeRemote');
    return this.closeFails
      ? Promise.reject(new Error('the close was refused'))
      : Promise.resolve(undefined);
  }
}

/** A presenter that answers as told and records the failures it was asked about. */
class FakePresenter implements FailurePresenter {
  outcome: PresenterOutcome = 'handled';
  textOf?: (failed: Failed) => string;
  seen: Failed[] = [];
  gate: Promise<void> = Promise.resolve();

  async present(failed: Failed): Promise<PresenterOutcome> {
    this.seen.push(failed);
    await this.gate;
    return this.outcome;
  }
}

interface Setup {
  editor: FakeEditor;
  connector: FakeConnector;
  presenter: FakePresenter;
  options: ResolverOptions;
  asked: string[];
  registration: Registration;
}

async function setup(
  changes: Partial<ResolverOptions> = {},
  readiness: Partial<Readiness> = {},
): Promise<Setup> {
  const editor = new FakeEditor();
  const connector = new FakeConnector();
  const presenter = new FakePresenter();
  const asked: string[] = [];
  const options: ResolverOptions = {
    family: 'ssh-remote',
    connector,
    presenter,
    cancellable: false,
    allowsTrust: false,
    titleOf: phase => `phase ${phase.name}`,
    startTitle: () => 'starting',
    ...changes,
  };
  const registration = await registerResolver(editor, options, {
    guard: () => {
      asked.push('guard');
      return Promise.resolve('serving');
    },
    resolversGranted: () => {
      asked.push('granted');
      return Promise.resolve(true);
    },
    ...readiness,
  });
  return {editor, connector, presenter, options, asked, registration};
}

function handleOf(registration: Registration): ResolverHandle {
  if (registration.kind !== 'registered') {
    throw new Error('the resolver did not register');
  }
  return registration.resolver;
}

function resolverOf(editor: FakeEditor): EditorResolver {
  const registered = editor.registered[0];
  if (registered === undefined) {
    throw new Error('no resolver registered');
  }
  return registered.resolver;
}

async function resolve(
  context: Setup,
  authority = AUTHORITY,
  attempt = 1,
): ReturnType<EditorResolver['resolve']> {
  return resolverOf(context.editor).resolve(authority, {
    resolveAttempt: attempt,
  });
}

/** 'pending' when `settling` has not settled by the time the timers of a tick have run, else 'settled'. */
async function settledWithin(settling: Promise<unknown>): Promise<string> {
  return Promise.race([
    settling.then(() => 'settled'),
    new Promise<string>(resolveTimer =>
      setTimeout(() => {
        resolveTimer('pending');
      }, 20),
    ),
  ]);
}

async function failureOf(context: Setup, attempt = 1): Promise<string> {
  try {
    await resolve(context, AUTHORITY, attempt);
    return 'resolved';
  } catch (caught) {
    return caught instanceof EditorError
      ? `${caught.origin}: ${caught.message}`
      : String(caught);
  }
}

describe('the resolver host: registration (contracts section 3.2)', () => {
  it('F-2501: it registers the resolver for the family', async () => {
    const {editor} = await setup();
    deepStrictEqual(
      editor.registered.map(entry => entry.prefix),
      ['ssh-remote'],
    );
  });

  it('F-2501: the answer says the resolver is registered', async () => {
    const {registration} = await setup();
    deepStrictEqual(registration.kind, 'registered');
  });

  it('R-54: when the other extension stands in nothing is registered', async () => {
    const {editor} = await setup(
      {},
      {guard: () => Promise.resolve('standing')},
    );
    deepStrictEqual(editor.registered, []);
  });

  it('R-54: when the other extension stands in the answer says so', async () => {
    const {registration} = await setup(
      {},
      {guard: () => Promise.resolve('standing')},
    );
    deepStrictEqual(registration.kind, 'standing');
  });

  it('R-54: when the other extension stands in the proposal is not even asked about', async () => {
    const {asked} = await setup({}, {guard: () => Promise.resolve('standing')});
    deepStrictEqual(asked, ['granted'].slice(1));
  });

  it('F-1403: without the resolvers proposal nothing is registered', async () => {
    const {editor} = await setup(
      {},
      {resolversGranted: () => Promise.resolve(false)},
    );
    deepStrictEqual(editor.registered, []);
  });

  it('F-1403: without the resolvers proposal the answer says so', async () => {
    const {registration} = await setup(
      {},
      {resolversGranted: () => Promise.resolve(false)},
    );
    deepStrictEqual(registration.kind, 'proposalMissing');
  });

  it('F-1403: the guard is asked before the proposal', async () => {
    const {asked} = await setup();
    deepStrictEqual(asked, ['guard', 'granted']);
  });
});

describe('the resolver host: a connection (F-2501)', () => {
  it('F-2501: the editor gets the address and the connection token', async () => {
    const context = await setup();
    const resolved = await resolve(context);
    deepStrictEqual(
      [resolved.host, resolved.port, resolved.connectionToken],
      ['127.0.0.1', 4321, 'token-value'],
    );
  });

  it('F-2501: the environment of the extension host and the tunnel pieces go to the editor unchanged', async () => {
    const context = await setup();
    const resolved = await resolve(context);
    deepStrictEqual(
      [resolved.extensionHostEnv, resolved.environmentTunnels],
      [CONNECTED.extensionHostEnv, CONNECTED.environmentTunnels],
    );
  });

  it('F-2001.BR-12: a connection is trusted only when the connector says so and the family allows it', async () => {
    const context = await setup({allowsTrust: true});
    context.connector.answer = {...CONNECTED, trusted: true};
    deepStrictEqual((await resolve(context)).isTrusted, true);
  });

  it('F-2001.BR-12: a family that does not allow trust never passes it on', async () => {
    const context = await setup({allowsTrust: false});
    context.connector.answer = {...CONNECTED, trusted: true};
    deepStrictEqual('isTrusted' in (await resolve(context)), false);
  });

  it('F-2001.BR-12: a connection the connector does not call trusted is not passed on as trusted', async () => {
    const context = await setup({allowsTrust: true});
    deepStrictEqual('isTrusted' in (await resolve(context)), false);
  });

  it('F-2507 6.3, BR-9: the host gives the editor neither a tunnel factory nor tunnel features', async () => {
    const context = await setup();
    const resolved = await resolve(context);
    deepStrictEqual(
      [
        'tunnelFactory' in resolverOf(context.editor),
        'tunnelFeatures' in resolved,
      ],
      [false, false],
    );
  });

  it('F-2501: the connector is given the target, the attempt, the window and its workspace', async () => {
    const context = await setup();
    await resolve(context, AUTHORITY, 1);
    deepStrictEqual(context.connector.inputs, [
      {
        target: {kind: 'plain', text: 'my-alias'},
        rawHostString: 'my-alias',
        attempt: 1,
        isReconnection: false,
        windowId: 'window-1',
        windowWorkspace: '/home/user/project',
      },
    ]);
  });

  it('F-2505: the second resolve after a connection is a reconnection', async () => {
    const context = await setup();
    await resolve(context, AUTHORITY, 1);
    await resolve(context, AUTHORITY, 2);
    deepStrictEqual(
      context.connector.inputs.map(input => input.isReconnection),
      [false, true],
    );
  });

  it('F-2501: an authority that does not decode is not available and not handled', async () => {
    const context = await setup();
    deepStrictEqual(
      await failureOf({...context, editor: context.editor}, 1).then(() =>
        resolve(context, 'nope+x').then(
          () => 'resolved',
          (caught: unknown) =>
            caught instanceof EditorError ? caught.origin : String(caught),
        ),
      ),
      'notAvailable(handled=false)',
    );
  });

  it('F-2501: an authority that does not decode never reaches the connector', async () => {
    const context = await setup();
    await resolve(context, 'nope+x').catch(() => undefined);
    deepStrictEqual(context.connector.inputs, []);
  });

  it('F-2501: an authority of another family is not available', async () => {
    const context = await setup();
    await rejects(resolve(context, 'wsl+Ubuntu'), EditorError);
  });
});

describe('the resolver host: progress (F-2304)', () => {
  it("F-2304: the progress starts with the extension's title", async () => {
    const context = await setup();
    context.connector.phases = [{name: 'installing'}];
    await resolve(context);
    deepStrictEqual(
      context.editor.progressRuns.map(entry => entry.title),
      ['starting'],
    );
  });

  it('F-2304: each stage the connector reports becomes the progress title, in order', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'initializing'}, {name: 'installing'}];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase initializing',
      'phase installing',
    ]);
  });

  it('contracts §3.2: a stage the connector flags for the details link reaches the progress flagged', async () => {
    const context = await setup();
    context.connector.phases = [
      {name: 'installing'},
      {name: 'initializing', details: true},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase installing',
      'phase initializing (details)',
    ]);
  });

  it('contracts §3.2: a stage whose flag is false has no link', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'initializing', details: false}];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase initializing',
    ]);
  });

  it('F-2304: the progress offers Cancel only to a family that allows it', async () => {
    const context = await setup({cancellable: true});
    context.connector.phases = [{name: 'installing'}];
    await resolve(context);
    deepStrictEqual(
      context.editor.progressRuns.map(entry => entry.cancellable),
      [true],
    );
  });

  it('F-2304.AC-2: BR-2, the progress of the ssh family has no Cancel', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'installing'}];
    await resolve(context);
    deepStrictEqual(
      context.editor.progressRuns.map(entry => entry.cancellable),
      [false],
    );
  });

  it("F-2304: the user's Cancel cancels the connector", async () => {
    const context = await setup({cancellable: true});
    context.connector.phases = [{name: 'installing'}];
    await resolve(context);
    context.editor.progressRuns[0]?.onCancel();
    deepStrictEqual(
      [context.connector.cancels, context.connector.cancelSources],
      [1, ['progress']],
    );
  });

  it('F-2304: the details link reveals the detail of the connect', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'installing'}];
    await resolve(context);
    context.editor.progressRuns[0]?.onDetails();
    deepStrictEqual(context.connector.reveals, 1);
  });

  it('F-2304.BR-8: the connector is not cancelled by a connect that ends', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual(context.connector.cancels, 0);
  });

  it('F-2304: after the connect no stage is listened for', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual(context.connector.listenerCount(), 2);
  });
});

describe('the resolver host: the progress has closed before a connect ends (card connect-90)', () => {
  it('F-0408 AC-19: a failing connect reaches its caller only after the progress promise settled', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'downloading'}];
    context.connector.failure = new Error('the build failed');
    const closeProgress: Array<() => void> = [];
    context.editor.closing = new Promise<void>(resolve => {
      closeProgress.push(resolve);
    });
    const events: string[] = [];
    const running = failureOf(context).then(text => {
      events.push(`caller: ${text}`);
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    events.push(
      `ended before release: ${String(context.editor.progressEnded)}`,
    );
    closeProgress[0]?.();
    await running;
    deepStrictEqual(
      [events, context.editor.progressEnded],
      [
        [
          'ended before release: 0',
          'caller: notAvailable(handled=true): the build failed',
        ],
        1,
      ],
    );
  });

  it('F-0408 AC-19: a progress that never closes holds the failure for 2 s and no longer', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'downloading'}];
    context.connector.failure = new Error('the build failed');
    context.editor.closing = new Promise<void>(() => undefined);
    let finished = false;
    const running = failureOf(context).then(text => {
      finished = true;
      return text;
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const before = finished;
    context.editor.fireTimers();
    const text = await running;
    deepStrictEqual(
      [
        before,
        text,
        context.editor.timers
          .map(timer => timer.milliseconds)
          .filter(milliseconds => milliseconds === 2000),
      ],
      [false, 'notAvailable(handled=true): the build failed', [2000]],
    );
  });

  it('F-0408 AC-19: a progress promise that rejects after its task changes nothing: the caller gets the connect’s error at once, with no wait', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'downloading'}];
    context.connector.failure = new Error('the build failed');
    context.editor.closingFails = true;
    const text = await failureOf(context);
    deepStrictEqual(
      [
        text,
        context.editor.progressEnded,
        context.editor.timers.filter(
          timer => timer.milliseconds === 2000 && timer.live,
        ).length,
      ],
      ['notAvailable(handled=true): the build failed', 1, 0],
    );
  });

  it('F-0408 AC-19: a connect that opened no progress waits for none', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'initializing', quiet: true}];
    context.connector.failure = new Error('the build failed');
    context.editor.closing = new Promise<void>(() => undefined);
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): the build failed',
    );
  });
});

describe('the resolver host: the progress opens lazily (card connect-78)', () => {
  it('F-2304 6.1: a connect whose phases are all quiet and that settles before the fallback opens no progress', async () => {
    const context = await setup();
    context.connector.phases = [
      {name: 'initializing', quiet: true},
      {name: 'settingUpTunnel', quiet: true},
    ];
    await resolve(context);
    context.editor.fireTimers();
    deepStrictEqual(
      [
        context.editor.progressRuns.length,
        context.editor.timers.map(timer => timer.milliseconds),
      ],
      [0, [1500]],
    );
  });

  it('F-2304 BR-11: the first phase that is not quiet opens the progress with its title', async () => {
    const context = await setup();
    context.connector.phases = [
      {name: 'initializing', quiet: true},
      {name: 'downloading'},
    ];
    await resolve(context);
    deepStrictEqual(
      [
        context.editor.progressRuns.map(entry => entry.title),
        context.editor.progressRuns[0]?.updates,
      ],
      [['starting'], ['phase downloading']],
    );
  });

  it('F-2304 BR-11: a connect with no phase that opens it shows the progress at the fallback', async () => {
    const context = await setup();
    context.connector.phases = [
      {name: 'initializing', details: true, quiet: true},
    ];
    context.connector.during = () => {
      context.editor.fireTimers();
    };
    await resolve(context);
    deepStrictEqual(
      [
        context.editor.progressRuns.map(entry => entry.title),
        context.editor.progressRuns[0]?.updates,
      ],
      [['starting'], ['phase initializing (details)']],
    );
  });

  /** What a connect with `phases` did to the progress, with the family's delay as given and the delay passing during the connect or not. */
  async function progressOf(
    delay: number | undefined,
    phases: ConnectPhase[],
    delayPasses: boolean,
  ): Promise<{
    runs: number;
    title: string | undefined;
    updates: string[] | undefined;
    timers: number[];
  }> {
    const context = await setup(
      delay === undefined ? {} : {progressDelayMilliseconds: delay},
    );
    context.connector.phases = phases;
    if (delayPasses) {
      context.connector.during = () => {
        context.editor.fireTimers();
      };
    }
    await resolve(context);
    context.editor.fireTimers();
    return {
      runs: context.editor.progressRuns.length,
      title: context.editor.progressRuns[0]?.title,
      updates: context.editor.progressRuns[0]?.updates,
      timers: context.editor.timers.map(timer => timer.milliseconds),
    };
  }

  it('containers-116: with a delay, a phase that is not quiet opens no progress before it, and the timer is the delay', async () => {
    const shown = await progressOf(
      500,
      [{name: 'initializing'}, {name: 'downloading'}],
      false,
    );
    deepStrictEqual([shown.runs, shown.timers], [0, [500]]);
  });

  it('containers-116: with a delay, the progress opens when it has passed, with the latest title of the phases before it', async () => {
    const shown = await progressOf(
      500,
      [{name: 'initializing'}, {name: 'downloading'}],
      true,
    );
    deepStrictEqual(
      [shown.title, shown.updates],
      ['starting', ['phase downloading']],
    );
  });

  /** A connect that holds, whose delay is 500 and whose opening beat is 300, with the timer of `milliseconds` fired on its own. */
  async function beatSetup(): Promise<{
    context: Setup;
    gate: ReturnType<typeof releaseGate>;
    running: Promise<unknown>;
    fire: (milliseconds: number) => void;
  }> {
    const context = await setup({
      progressDelayMilliseconds: 500,
      openingBeatMilliseconds: 300,
    });
    const gate = releaseGate();
    context.connector.hold = gate.promise;
    const running = resolve(context);
    await Promise.resolve();
    return {
      context,
      gate,
      running,
      fire: milliseconds => {
        context.editor.timers
          .find(timer => timer.live && timer.milliseconds === milliseconds)
          ?.callback();
      },
    };
  }

  it('#4037: a stage told before the progress opens is reported a beat after the opening, not with it', async () => {
    const {context, gate, running, fire} = await beatSetup();
    context.connector.emit({name: 'downloading'});
    fire(500);
    const opening = context.editor.progressRuns[0]?.updates.slice();
    fire(300);
    await Promise.resolve();
    gate.release();
    await running;
    deepStrictEqual(
      [opening, context.editor.progressRuns[0]?.updates],
      [[], ['phase downloading']],
    );
  });

  it('#4037: the latest stage told during the beat is the one reported after it', async () => {
    const {context, gate, running, fire} = await beatSetup();
    context.connector.emit({name: 'downloading'});
    fire(500);
    context.connector.emit({name: 'installing'});
    fire(300);
    await Promise.resolve();
    gate.release();
    await running;
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase installing',
    ]);
  });

  it('#4037: a connect that ends during the beat reports its stage as it ends', async () => {
    const {context, gate, running, fire} = await beatSetup();
    context.connector.emit({name: 'downloading'});
    fire(500);
    gate.release();
    await running;
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase downloading',
    ]);
  });

  it('#4037: with no stage told before the progress opens there is no beat, and a stage after it is reported at once', async () => {
    const {context, gate, running, fire} = await beatSetup();
    fire(500);
    context.connector.emit({name: 'downloading'});
    const reported = context.editor.progressRuns[0]?.updates.slice();
    gate.release();
    await running;
    deepStrictEqual(
      [
        reported,
        context.editor.timers.some(timer => timer.milliseconds === 300),
      ],
      [['phase downloading'], false],
    );
  });

  it('containers-116: without a delay, a phase that is not quiet opens the progress at once', async () => {
    const shown = await progressOf(undefined, [{name: 'downloading'}], false);
    deepStrictEqual([shown.runs, shown.timers], [1, [1500, 2000]]);
  });

  it('connect-106: two stages that say the same give one report, and a stage that says another gives its own', async () => {
    const context = await setup({
      titleOf: phase => (phase.name === 'downloading' ? 'second' : 'same'),
    });
    context.connector.phases = [
      {name: 'initializing', details: true},
      {name: 'settingUpTunnel', details: true},
      {name: 'downloading'},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'same (details)',
      'second',
    ]);
  });

  it('contracts §3.2: once open, a quiet phase updates the progress', async () => {
    const context = await setup();
    context.connector.phases = [
      {name: 'downloading'},
      {name: 'settingUpTunnel', quiet: true},
    ];
    await resolve(context);
    deepStrictEqual(
      [
        context.editor.progressRuns.length,
        context.editor.progressRuns[0]?.updates,
      ],
      [1, ['phase downloading', 'phase settingUpTunnel']],
    );
  });

  /** The increments the progress got for `phases`, with the stage text `titleOf` gives them and the option as given. */
  async function incrementsFor(
    phases: ConnectPhase[],
    determinateStages: boolean | undefined,
    quietFirst = false,
  ): Promise<Array<number | undefined>> {
    const context = await setup({
      ...(determinateStages === undefined ? {} : {determinateStages}),
      titleOf: phase => (phase.name === 'initializing' ? '' : phase.name),
    });
    context.connector.phases = quietFirst
      ? phases.map(phase => ({...phase, quiet: true}))
      : phases;
    await resolve(context);
    return context.editor.progressRuns[0]?.increments ?? [];
  }

  it('containers-55: with determinate stages on, a stage report carries increment 0', async () => {
    deepStrictEqual(
      await incrementsFor(
        [{name: 'startingServer'}, {name: 'installing'}],
        true,
      ),
      [0, 0],
    );
  });

  it('containers-55: the increments of the download follow its percents: 0, 40, 100 add 0, 40, 60', async () => {
    deepStrictEqual(
      await incrementsFor(
        [
          {name: 'serverDownloadPercent', percent: 0},
          {name: 'serverDownloadPercent', percent: 40},
          {name: 'serverDownloadPercent', percent: 100},
        ],
        true,
      ),
      [0, 40, 60],
    );
  });

  it('containers-55: a percent lower than the last adds nothing, and a later higher one adds only the difference', async () => {
    deepStrictEqual(
      await incrementsFor(
        [
          {name: 'serverDownloadPercent', percent: 50},
          {name: 'serverDownloadPercent', percent: 30},
          {name: 'serverDownloadPercent', percent: 70},
        ],
        true,
      ),
      [50, 0, 20],
    );
  });

  it('containers-55: a download phase with no percent counts as 0', async () => {
    deepStrictEqual(
      await incrementsFor([{name: 'serverDownloadPercent'}], true),
      [0],
    );
  });

  it('containers-55: a stage with no text adds no report, and the one with text carries its increment', async () => {
    deepStrictEqual(
      await incrementsFor(
        [{name: 'initializing'}, {name: 'startingServer'}],
        true,
      ),
      [0],
    );
  });

  it('connect-108: a stage with no message between two titled ones adds no step, so that the text is not blanked', async () => {
    const context = await setup({
      titleOf: phase => (phase.name === 'opened' ? '' : phase.name),
    });
    context.connector.phases = [
      {name: 'initializing'},
      {name: 'opened'},
      {name: 'installing'},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'initializing',
      'installing',
    ]);
  });

  it('connect-108: a progress opened by a stage with no message reports nothing until a stage speaks', async () => {
    const context = await setup({
      titleOf: phase => (phase.name === 'opened' ? '' : phase.name),
    });
    context.connector.phases = [{name: 'opened'}, {name: 'installing'}];
    await resolve(context);
    deepStrictEqual(
      [
        context.editor.progressRuns.length,
        context.editor.progressRuns[0]?.updates,
      ],
      [1, ['installing']],
    );
  });

  it('containers-55: the percents counted before the progress opened reach its first report', async () => {
    const context = await setup({
      determinateStages: true,
      titleOf: phase => phase.name,
    });
    context.connector.phases = [
      {name: 'serverDownloadPercent', percent: 30, quiet: true},
      {name: 'serverDownloadPercent', percent: 80, quiet: true},
      {name: 'startingServer'},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.increments, [80]);
  });

  it('containers-55: with the option off or absent no report carries an increment', async () => {
    const phases: ConnectPhase[] = [
      {name: 'serverDownloadPercent', percent: 40},
      {name: 'startingServer'},
    ];
    deepStrictEqual(
      [
        await incrementsFor(phases, false),
        await incrementsFor(phases, undefined),
      ],
      [
        [undefined, undefined],
        [undefined, undefined],
      ],
    );
  });

  it('contracts §3.2: the progress ends when the connect settles', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'downloading'}];
    await resolve(context);
    await Promise.resolve();
    deepStrictEqual(context.editor.progressEnded, 1);
  });
});

describe('the resolver host: a failure (contracts section 3.2)', () => {
  it('F-2505: a failure that may pass is temporarily not available, with its text', async () => {
    const context = await setup();
    context.connector.answer = {...FAILURE, retryable: true};
    deepStrictEqual(
      await failureOf(context),
      'temporarilyNotAvailable: Could not reach the host.',
    );
  });

  it('F-2601 AC-20: BR-9, a failure while reconnecting is plain not available and the presenter is not asked', async () => {
    const context = await setup();
    await resolve(context);
    context.connector.answer = FAILURE;
    deepStrictEqual(
      [await failureOf(context, 2), context.presenter.seen.length],
      ['notAvailable(handled=false): Could not reach the host.', 0],
    );
  });

  it('F-0502: a silent failure is plain not available and the presenter is not asked', async () => {
    const context = await setup();
    context.connector.answer = {...FAILURE, silent: true};
    deepStrictEqual(
      [await failureOf(context), context.presenter.seen.length],
      ['notAvailable(handled=false): Could not reach the host.', 0],
    );
  });

  it('F-2108: a user who was told already gets a handled error and the presenter is not asked', async () => {
    const context = await setup();
    context.connector.answer = {...FAILURE, userAlreadyNotified: true};
    deepStrictEqual(
      [await failureOf(context), context.presenter.seen.length],
      ['notAvailable(handled=true): Could not reach the host.', 0],
    );
  });

  it('F-2601: any other failure goes to the presenter', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    await failureOf(context);
    deepStrictEqual(context.presenter.seen, [FAILURE]);
  });

  it('F-2501 AC-15: a first resolve that fails reaches core as a handled error once the presenter has shown it, so core adds no notification', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): Could not reach the host.',
    );
  });

  it('F-6208.BR-4: the editor is answered only after the presenter has', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    const latch = {open: (): void => undefined};
    context.presenter.gate = new Promise<void>(resolveGate => {
      latch.open = resolveGate;
    });
    let answered = false;
    const pending = failureOf(context).then(text => {
      answered = true;
      return text;
    });
    await new Promise(resolveTimer => setTimeout(resolveTimer, 10));
    const before = answered;
    latch.open();
    await pending;
    deepStrictEqual([before, answered], [false, true]);
  });

  it('F-6208.BR-4: a presenter that says reload reloads the window', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    context.presenter.outcome = 'reload';
    await failureOf(context);
    deepStrictEqual(context.editor.actions, ['reload']);
  });

  it('F-0701 AC-33: a presenter that says closeRemote closes the remote once and leaves the resolve pending, so no Disconnected state shows', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    context.presenter.outcome = 'closeRemote';
    deepStrictEqual(
      [await settledWithin(failureOf(context)), context.editor.actions],
      ['pending', ['closeRemote']],
    );
  });

  it('F-0701 AC-33: a close that is refused falls back to the editor’s handled not-available error, so the window is not stuck on Opening Remote', async () => {
    const context = await setup();
    context.editor.closeFails = true;
    context.connector.answer = FAILURE;
    context.presenter.outcome = 'closeRemote';
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): Could not reach the host.',
    );
  });

  it('F-0701 AC-33: a leaving failure skips the presenter and every failure surface, closes the remote and stays pending, with one info line in the log', async () => {
    const lines: string[] = [];
    const context = await setup({log: {info: line => lines.push(line)}});
    context.connector.answer = {...FAILURE, leaving: true};
    deepStrictEqual(
      [
        await settledWithin(failureOf(context)),
        context.presenter.seen.length,
        context.editor.actions,
        lines.length,
      ],
      ['pending', 0, ['closeRemote'], 1],
    );
  });

  it('F-0701 AC-33: a leaving failure whose close is refused gives the handled not-available error', async () => {
    const context = await setup();
    context.editor.closeFails = true;
    context.connector.answer = {...FAILURE, leaving: true};
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): Could not reach the host.',
    );
  });

  it('F-2601: a handled outcome changes nothing about the window', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    await failureOf(context);
    deepStrictEqual(context.editor.actions, []);
  });

  it('F-2601: a reason that is a string id has no text for the editor', async () => {
    const context = await setup();
    context.connector.answer = {...FAILURE, reason: {id: 'S030'}};
    deepStrictEqual(await failureOf(context), 'notAvailable(handled=true): ');
  });

  it('F-2601: a connector that throws is told to the user like any failure, with its message', async () => {
    const context = await setup();
    context.connector.failure = new Error('the connector broke');
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): the connector broke',
    );
  });

  it('F-2601: a connector that throws is presented as an unknown failure that is not retried', async () => {
    const context = await setup();
    context.connector.failure = new Error('the connector broke');
    await failureOf(context);
    deepStrictEqual(
      context.presenter.seen.map(seen => [seen.kind, seen.retryable]),
      [['unknown', false]],
    );
  });

  it('F-2601: a connector that throws a text has that text as the reason', async () => {
    const context = await setup();
    context.connector.thrownText = 'plain refusal';
    deepStrictEqual(
      await failureOf(context),
      'notAvailable(handled=true): plain refusal',
    );
  });

  it('F-2601: a connector that throws leaves the connection failed', async () => {
    const context = await setup();
    context.connector.failure = new Error('the connector broke');
    await resolve(context).catch(() => undefined);
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'failed',
    );
  });
});

describe("the resolver host: the window's connection (F-8201.BR-3)", () => {
  it('F-8201.BR-3: before any resolve there is no connection', async () => {
    const {registration} = await setup();
    deepStrictEqual(handleOf(registration).currentConnection(), undefined);
  });

  it('contracts §3.2: before any resolve nothing has settled', async () => {
    const {registration} = await setup();
    deepStrictEqual(handleOf(registration).lastResolve(), 'none');
  });

  it('contracts §3.2: after a resolve that succeeded the last resolve succeeded', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual(handleOf(context.registration).lastResolve(), 'succeeded');
  });

  it('contracts §3.2: after a resolve that failed the last resolve failed', async () => {
    const context = await setup();
    context.connector.failure = new Error('the connector broke');
    await resolve(context).catch(() => undefined);
    deepStrictEqual(handleOf(context.registration).lastResolve(), 'failed');
  });

  it('F-8201.BR-3: while the connector works the connection is resolving', async () => {
    const context = await setup();
    let seen: string | undefined;
    context.connector.during = () => {
      seen = handleOf(context.registration).currentConnection()?.state;
    };
    await resolve(context);
    deepStrictEqual(seen, 'resolving');
  });

  it('F-8201.BR-3: after a success it is connected, with the decoded target', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'connected',
    );
  });

  it('F-8201.BR-3: the connection names the target the authority decoded to', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.decodedTarget
        .rawHostString,
      'my-alias',
    );
  });

  it('F-8201.BR-3: after a failure it is failed', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    await failureOf(context);
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'failed',
    );
  });

  it('F-2505: a lost transport is reported by the connector and followed', async () => {
    const context = await setup();
    await resolve(context);
    context.connector.lose();
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'transportLost',
    );
  });

  it('F-2505: a closed transport is reported by the connector and followed', async () => {
    const context = await setup();
    await resolve(context);
    context.connector.close();
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'transportClosed',
    );
  });

  it('F-3906.rule7: the first resolve to settle is announced once', async () => {
    const context = await setup();
    let calls = 0;
    handleOf(context.registration).onFirstResolveSettled(() => {
      calls += 1;
    });
    await resolve(context, AUTHORITY, 1);
    await resolve(context, AUTHORITY, 2);
    deepStrictEqual(calls, 1);
  });

  it('F-3906.rule7: a failed first resolve counts as settled', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    let calls = 0;
    handleOf(context.registration).onFirstResolveSettled(() => {
      calls += 1;
    });
    await failureOf(context);
    deepStrictEqual(calls, 1);
  });

  it('F-3906.rule7: a listener that comes after the first settle is called at once', async () => {
    const context = await setup();
    await resolve(context);
    let calls = 0;
    handleOf(context.registration).onFirstResolveSettled(() => {
      calls += 1;
    });
    deepStrictEqual(calls, 1);
  });
});

describe('the resolver host: every settled resolve is announced (card containers-35)', () => {
  it('card containers-35: onResolveSettled fires once per resolve that settles, the first and a later one, connected or not', async () => {
    const context = await setup();
    const states: Array<string | undefined> = [];
    handleOf(context.registration).onResolveSettled(() => {
      states.push(handleOf(context.registration).currentConnection()?.state);
    });
    await resolve(context, AUTHORITY, 1);
    context.connector.answer = FAILURE;
    await failureOf(context);
    deepStrictEqual(states, ['connected', 'failed']);
  });

  it('card containers-35: onResolveSettled does not fire for a resolve that is still running, nor for a lost transport', async () => {
    const context = await setup();
    let calls = 0;
    handleOf(context.registration).onResolveSettled(() => {
      calls += 1;
    });
    await resolve(context);
    context.connector.close();
    deepStrictEqual(calls, 1);
  });

  it('card containers-35: onFirstResolveSettled still fires once', async () => {
    const context = await setup();
    let first = 0;
    let every = 0;
    handleOf(context.registration).onFirstResolveSettled(() => {
      first += 1;
    });
    handleOf(context.registration).onResolveSettled(() => {
      every += 1;
    });
    await resolve(context, AUTHORITY, 1);
    await resolve(context, AUTHORITY, 2);
    deepStrictEqual([first, every], [1, 2]);
  });
});

describe('the resolver host: leaving the remote (F-2412 AC-17)', () => {
  it('F-2412 AC-17: a resolve after leave() starts no progress and no connect, and ends handled', async () => {
    const context = await setup();
    handleOf(context.registration).leave();
    deepStrictEqual(
      [
        await failureOf(context),
        context.editor.progressRuns.length,
        context.connector.inputs.length,
      ],
      ['notAvailable(handled=true): ', 0, 0],
    );
  });

  it('F-2412 AC-17: stay() puts the resolver back', async () => {
    const context = await setup();
    context.connector.phases = [{name: 'installing'}];
    handleOf(context.registration).leave();
    handleOf(context.registration).stay();
    await resolve(context);
    deepStrictEqual(
      [context.editor.progressRuns.length, context.connector.inputs.length],
      [1, 1],
    );
  });

  it('F-2412 AC-17: a resolve after leave() leaves the connection state alone', async () => {
    const context = await setup();
    await resolve(context);
    handleOf(context.registration).leave();
    await failureOf(context, 2);
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'connected',
    );
  });
});

describe('the resolver host: teardown (F-2304.BR-8)', () => {
  it('F-2304.BR-8: disposing unregisters the resolver', async () => {
    const context = await setup();
    handleOf(context.registration).dispose();
    deepStrictEqual(context.editor.disposed, 1);
  });

  it('F-2304.BR-8: disposing cancels the connector, once', async () => {
    const context = await setup();
    handleOf(context.registration).dispose();
    deepStrictEqual(
      [context.connector.cancels, context.connector.cancelSources],
      [1, ['dispose']],
    );
  });

  it('F-2304.BR-8: after disposing the transport events are not followed', async () => {
    const context = await setup();
    await resolve(context);
    handleOf(context.registration).dispose();
    context.connector.lose();
    deepStrictEqual(
      handleOf(context.registration).currentConnection()?.state,
      'connected',
    );
  });

  /** A window torn down while its connector works, which then ends the resolve as cancelled. */
  async function disposedDuringResolve(): Promise<Setup> {
    const context = await setup();
    context.connector.answer = {...FAILURE, kind: 'cancelled'};
    context.connector.during = () => {
      handleOf(context.registration).dispose();
    };
    return context;
  }

  it('F-2304.BR-8: a resolve that ends in a failure after disposing is answered as handled', async () => {
    deepStrictEqual(
      await failureOf(await disposedDuringResolve()),
      'notAvailable(handled=true): Could not reach the host.',
    );
  });

  it('F-2304.BR-8: a resolve that ends in a failure after disposing asks the presenter nothing', async () => {
    const context = await disposedDuringResolve();
    await failureOf(context);
    deepStrictEqual(context.presenter.seen, []);
  });
});

describe('the resolver host: resolves that overlap', () => {
  it('F-2501: a second resolve waits until the first has ended', async () => {
    const context = await setup();
    const gate = {open: (): void => undefined};
    context.connector.hold = new Promise<void>(resolveGate => {
      gate.open = resolveGate;
    });
    const first = resolve(context, AUTHORITY, 1);
    const second = resolve(context, AUTHORITY, 2);
    await new Promise(resolveTimer => setTimeout(resolveTimer, 10));
    const startedBefore = context.connector.inputs.length;
    gate.open();
    await Promise.all([first, second]);
    deepStrictEqual(
      [startedBefore, context.connector.inputs.map(input => input.attempt)],
      [1, [1, 2]],
    );
  });

  it('F-2501: a second resolve still runs after the first failed', async () => {
    const context = await setup();
    context.connector.answer = FAILURE;
    await failureOf(context, 1);
    context.connector.answer = CONNECTED;
    await resolve(context, AUTHORITY, 2);
    deepStrictEqual(
      context.connector.inputs.map(input => input.attempt),
      [1, 2],
    );
  });
});

describe('the resolver host: a registration the editor refuses', () => {
  it('F-2501: the connector keeps no listener of the host', async () => {
    const editor = new FakeEditor();
    editor.refuses = true;
    const connector = new FakeConnector();
    const outcome = await registerResolver(
      editor,
      {
        family: 'ssh-remote',
        connector,
        presenter: new FakePresenter(),
        cancellable: false,
        allowsTrust: false,
        titleOf: () => '',
        startTitle: () => '',
      },
      {
        guard: () => Promise.resolve('serving'),
        resolversGranted: () => Promise.resolve(true),
      },
    ).then(
      () => 'registered',
      () => 'refused',
    );
    deepStrictEqual([outcome, connector.listenerCount()], ['refused', 0]);
  });
});

describe('the resolver host: the canonical mapping (card containers-22)', () => {
  /** A dev-container setup whose mapping records what it was given and answers `answer`. */
  async function mapping(
    answer: () => Promise<string | undefined>,
  ): Promise<{context: Setup; given: unknown[]; warned: string[]}> {
    const given: unknown[] = [];
    const warned: string[] = [];
    const context = await setup({
      family: 'dev-container',
      canonical: {
        pathOf: (uri, decoded) => {
          given.push([uri, decoded]);
          return answer();
        },
        warn: message => {
          warned.push(message);
        },
      },
    });
    return {context, given, warned};
  }

  it('contracts §3.2: a family with a mapping registers canonicalPath', async () => {
    const {context} = await mapping(() => Promise.resolve(undefined));
    deepStrictEqual(
      typeof resolverOf(context.editor).canonicalPath,
      'function',
    );
  });

  it('contracts §3.2: a family without one registers none', async () => {
    const context = await setup();
    deepStrictEqual('canonicalPath' in resolverOf(context.editor), false);
  });

  it('contracts §3.2: the mapping gets the decoded target of this family', async () => {
    const {context, given} = await mapping(() => Promise.resolve('/home/u/x'));
    const answer = await resolverOf(context.editor).canonicalPath?.(
      'dev-container+7b7d',
      '/workspaces/x',
    );
    deepStrictEqual(
      [answer, given],
      [
        '/home/u/x',
        [
          [
            {authority: 'dev-container+7b7d', path: '/workspaces/x'},
            {
              family: 'dev-container',
              target: {payload: '7b7d'},
              rawHostString: '7b7d',
            },
          ],
        ],
      ],
    );
  });

  it("contracts §3.2: another family's authority maps to nothing", async () => {
    const {context, given} = await mapping(() => Promise.resolve('/x'));
    deepStrictEqual(
      [
        await resolverOf(context.editor).canonicalPath?.('ssh-remote+h', '/x'),
        given,
      ],
      [undefined, []],
    );
  });

  it('contracts §3.2: a malformed authority maps to nothing', async () => {
    const {context, given} = await mapping(() => Promise.resolve('/x'));
    deepStrictEqual(
      [
        await resolverOf(context.editor).canonicalPath?.('dev-container', '/x'),
        given,
      ],
      [undefined, []],
    );
  });

  it('contracts §3.2: a mapping that rejects answers nothing and warns', async () => {
    const {context, warned} = await mapping(() =>
      Promise.reject(new Error('boom')),
    );
    deepStrictEqual(
      [
        await resolverOf(context.editor).canonicalPath?.(
          'dev-container+7b7d',
          '/workspaces/x',
        ),
        warned,
      ],
      [
        undefined,
        [
          'the canonical URI of dev-container+7b7d/workspaces/x could not be mapped: Error: boom',
        ],
      ],
    );
  });

  it('contracts §3.2: the mapping may answer later', async () => {
    const {context} = await mapping(
      () =>
        new Promise(resolve => {
          setImmediate(() => {
            resolve('/late');
          });
        }),
    );
    deepStrictEqual(
      await resolverOf(context.editor).canonicalPath?.(
        'dev-container+7b7d',
        '/workspaces/x',
      ),
      '/late',
    );
  });
});

/** A connector that serves an exec server, as the steered answer says. */
class ExecConnector extends FakeConnector {
  execAnswer: {execServer: ExecServerHandle} | Failed = {
    execServer: {name: 'exec'},
  };
  execInputs: ConnectInput[] = [];
  execFailure: Error | undefined;

  execServer(
    input: ConnectInput,
  ): Promise<{execServer: ExecServerHandle} | Failed> {
    this.execInputs.push(input);
    for (const phase of this.phases) {
      for (const listener of this.phaseListeners) {
        listener(phase);
      }
    }
    if (this.execFailure !== undefined) {
      return Promise.reject(this.execFailure);
    }
    return Promise.resolve(this.execAnswer);
  }
}

/** A promise and the function that settles it. */
function releaseGate(): {promise: Promise<void>; release: () => void} {
  const gate = {promise: Promise.resolve(), release: (): void => undefined};
  gate.promise = new Promise<void>(resolveGate => {
    gate.release = () => {
      resolveGate();
    };
  });
  return gate;
}

/** A host whose connector serves exec servers. */
async function execScene(
  changes: Partial<ResolverOptions> = {},
): Promise<Setup & {served: ExecConnector}> {
  const served = new ExecConnector();
  const context = await setup({connector: served, ...changes});
  return {...context, served};
}

async function execFailureOf(
  context: Setup,
  authority = AUTHORITY,
): Promise<string> {
  try {
    await resolverOf(context.editor).resolveExecServer?.(authority, {
      resolveAttempt: 0,
    });
    return 'served';
  } catch (caught) {
    return caught instanceof EditorError
      ? `${caught.origin}: ${caught.message}`
      : String(caught);
  }
}

describe('the resolver host: exec servers', () => {
  it('brief-remote-ssh-engines §2: a connector with no exec server registers a resolver with none', async () => {
    const context = await setup();
    deepStrictEqual(resolverOf(context.editor).resolveExecServer, undefined);
  });

  it('brief-remote-ssh-engines §2: the exec server the connector serves is the resolver’s answer', async () => {
    const context = await execScene();
    deepStrictEqual(
      await resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
        resolveAttempt: 3,
      }),
      {name: 'exec'},
    );
  });

  it('brief-remote-ssh-engines §2: the connector is asked with the decoded target and the attempt', async () => {
    const context = await execScene();
    await resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
      resolveAttempt: 3,
    });
    deepStrictEqual(
      context.served.execInputs.map(input => [
        input.rawHostString,
        input.attempt,
        input.isReconnection,
        input.windowId,
      ]),
      [['my-alias', 3, false, 'window-1']],
    );
  });

  it('brief-remote-ssh-engines §2: after a resolve that worked, the exec server’s connect is a reconnection', async () => {
    const context = await execScene();
    await resolve(context);
    await resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
      resolveAttempt: 4,
    });
    deepStrictEqual(
      context.served.execInputs.map(input => input.isReconnection),
      [true],
    );
  });

  it('brief-remote-ssh-engines §2: a failure is the editor’s unavailable error, not handled, with the failure’s text', async () => {
    const context = await execScene();
    context.served.execAnswer = FAILURE;
    deepStrictEqual(
      await execFailureOf(context),
      'notAvailable(handled=false): Could not reach the host.',
    );
  });

  it('brief-remote-ssh-engines §2: the presenter’s text for the failure is the error’s message', async () => {
    const context = await execScene();
    context.served.execAnswer = FAILURE;
    context.presenter.textOf = () => 'The dialog’s text.';
    deepStrictEqual(
      await execFailureOf(context),
      'notAvailable(handled=false): The dialog’s text.',
    );
  });

  it('brief-remote-ssh-engines §2: a failure shows no dialog', async () => {
    const context = await execScene();
    context.served.execAnswer = FAILURE;
    await execFailureOf(context);
    deepStrictEqual(context.presenter.seen, []);
  });

  it('brief-remote-ssh-engines §2: a connector that throws becomes a failure of the unknown kind with its message', async () => {
    const context = await execScene();
    context.served.execFailure = new Error('the connector broke');
    deepStrictEqual(
      await execFailureOf(context),
      'notAvailable(handled=false): the connector broke',
    );
  });

  it('brief-remote-ssh-engines §2: an authority of another family is not available', async () => {
    const context = await execScene();
    deepStrictEqual(
      await execFailureOf(context, 'wsl+Ubuntu'),
      'notAvailable(handled=false): ',
    );
  });

  it('brief-remote-ssh-engines §2: a window that is leaving gets a handled unavailable error', async () => {
    const context = await execScene();
    handleOf(context.registration).leave();
    deepStrictEqual(
      await execFailureOf(context),
      'notAvailable(handled=true): ',
    );
  });

  it('brief-remote-ssh-engines §2: the progress shows the stages of the connect made for the exec server', async () => {
    const context = await execScene();
    context.served.phases = [{name: 'initializing'}];
    await resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
      resolveAttempt: 1,
    });
    deepStrictEqual(
      context.editor.progressRuns.map(entry => entry.updates),
      [['phase initializing']],
    );
  });

  it('brief-remote-ssh-engines §2: an exec server is asked for after the resolve in front of it has ended', async () => {
    const context = await execScene();
    const gate = releaseGate();
    context.served.hold = gate.promise;
    const first = resolve(context);
    const second = resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
      resolveAttempt: 2,
    });
    await Promise.resolve();
    const before = context.served.execInputs.length;
    gate.release();
    await Promise.all([first, second]);
    deepStrictEqual([before, context.served.execInputs.length], [0, 1]);
  });
});

describe('the resolver host settings of the WSL family (card #5224, con-4)', () => {
  /** A WSL family set up with the options the family turns on, its progress taking the connector's title. */
  function wslSetup(): Promise<Setup> {
    return setup({
      family: 'wsl',
      ...WSL_RESOLVER_OPTIONS,
      startTitle: () => {
        throw new Error('the title is the connector’s');
      },
    });
  }

  it('(con4-options) the family turns the six options on', () => {
    deepStrictEqual(WSL_RESOLVER_OPTIONS, {
      malformedHandled: true,
      emptyStageClearsText: true,
      barFromConnector: true,
      titleFromConnector: true,
      presentInsideProgress: true,
      progressDelayMilliseconds: 1500,
    });
  });

  it('(con4-silent) a malformed authority of the family ends as the handled error with no connect and no progress', async () => {
    const context = await wslSetup();
    let error = 'resolved';
    try {
      await resolve(context, 'wsl+Ubuntu@nope+x');
    } catch (caught) {
      error = caught instanceof EditorError ? caught.origin : 'other';
    }
    deepStrictEqual(
      [
        error,
        context.connector.inputs.length,
        context.editor.progressRuns.length,
      ],
      ['notAvailable(handled=true)', 0, 0],
    );
  });

  it('(con4-no-phase-before-title) a stage before one that carries the title opens no progress', async () => {
    const context = await wslSetup();
    context.connector.phases = [{name: 'startingSubsystem'}];
    await resolve(context, 'wsl+Ubuntu');
    deepStrictEqual(context.editor.progressRuns.length, 0);
  });

  it('(con4-delay) the progress of a connect whose stage carried the title opens only after 1500 ms', async () => {
    const context = await wslSetup();
    const gate = releaseGate();
    context.connector.hold = gate.promise;
    context.connector.phases = [
      {name: 'startingSubsystem', progressTitle: 'Starting VS Code in WSL (x)'},
    ];
    const running = resolve(context, 'wsl+Ubuntu');
    await Promise.resolve();
    const before = context.editor.progressRuns.length;
    const delays = context.editor.timers.map(timer => timer.milliseconds);
    context.editor.fireTimers();
    gate.release();
    await running;
    deepStrictEqual(
      [before, delays.includes(1500), context.editor.progressRuns.length],
      [0, true, 1],
    );
  });
});

describe('the resolver host options of the WSL family (card wsl-18)', () => {
  const MALFORMED_WSL = 'wsl+Ubuntu@nope+x';
  const MALFORMED_SSH = 'ssh-remote+7b7d';

  /** What resolving `authority` gives: the editor's error, the connects made and the progresses opened. */
  async function malformedOutcome(
    context: Setup,
    authority: string,
  ): Promise<[string, number, number]> {
    let error = 'resolved';
    try {
      await resolve(context, authority);
    } catch (caught) {
      error = caught instanceof EditorError ? caught.origin : 'other';
    }
    return [
      error,
      context.connector.inputs.length,
      context.editor.progressRuns.length,
    ];
  }

  it('wsl-18: with malformedHandled, a malformed authority of the family and a bad outer give the handled error, with no connect and no progress', async () => {
    const context = await setup({family: 'wsl', malformedHandled: true});
    deepStrictEqual(
      [
        await malformedOutcome(context, MALFORMED_WSL),
        await malformedOutcome(context, 'wsl+Ubuntu@nope'),
      ],
      [
        ['notAvailable(handled=true)', 0, 0],
        ['notAvailable(handled=true)', 0, 0],
      ],
    );
  });

  it('wsl-18: without malformedHandled, a malformed authority of the family is unhandled', async () => {
    const context = await setup({family: 'wsl'});
    deepStrictEqual(await malformedOutcome(context, MALFORMED_WSL), [
      'notAvailable(handled=false)',
      0,
      0,
    ]);
  });

  it('wsl-18: with malformedHandled, a malformed authority of another family stays unhandled', async () => {
    const context = await setup({family: 'wsl', malformedHandled: true});
    deepStrictEqual(await malformedOutcome(context, MALFORMED_SSH), [
      'notAvailable(handled=false)',
      0,
      0,
    ]);
  });

  /** A title that is empty for the stage `opened`, as the family's titleOf gives it. */
  function emptyOpened(phase: ConnectPhase): string {
    return phase.name === 'opened' ? '' : `phase ${phase.name}`;
  }

  it('wsl-18: with emptyStageClearsText, an empty stage that opens the progress, and one after it, are reported as empty messages', async () => {
    const context = await setup({
      emptyStageClearsText: true,
      titleOf: emptyOpened,
    });
    context.connector.phases = [
      {name: 'opened'},
      {name: 'initializing'},
      {name: 'opened'},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      '',
      'phase initializing',
      '',
    ]);
  });

  it('wsl-18: without emptyStageClearsText, an empty stage adds no report', async () => {
    const context = await setup({titleOf: emptyOpened});
    context.connector.phases = [{name: 'initializing'}, {name: 'opened'}];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.updates, [
      'phase initializing',
    ]);
  });

  /** The increments the progress got for stages named `phases`, in order. */
  async function incrementsFor(
    phases: ConnectPhase[],
  ): Promise<Array<number | undefined>> {
    const context = await setup({barFromConnector: true});
    context.connector.phases = phases;
    await resolve(context);
    return context.editor.progressRuns[0]?.increments ?? [];
  }

  it('wsl-18: with barFromConnector, the increments for bars of 1, 9, 44, 45 and 90 are the steps between them', async () => {
    deepStrictEqual(
      await incrementsFor([
        {name: 'initializing', barPosition: 1},
        {name: 'downloading', barPosition: 9},
        {name: 'installing', barPosition: 44},
        {name: 'startingServer', barPosition: 45},
        {name: 'opened', barPosition: 90},
      ]),
      [1, 8, 35, 1, 45],
    );
  });

  it('wsl-18: with barFromConnector, a lower bar after a higher one adds 0', async () => {
    deepStrictEqual(
      await incrementsFor([
        {name: 'initializing', barPosition: 50},
        {name: 'downloading', barPosition: 20},
      ]),
      [50, 0],
    );
  });

  it('wsl-18: with barFromConnector, a stage without a bar adds no increment, and the first bar ends the indefinite one', async () => {
    deepStrictEqual(
      await incrementsFor([
        {name: 'initializing'},
        {name: 'downloading', barPosition: 7},
        {name: 'installing'},
      ]),
      [undefined, 7, undefined],
    );
  });

  it('wsl-18: with barFromConnector, a progress that opens late starts at the highest bar the connector named', async () => {
    const context = await setup({
      barFromConnector: true,
      progressDelayMilliseconds: 1500,
    });
    const gate = releaseGate();
    context.connector.hold = gate.promise;
    context.connector.phases = [
      {name: 'initializing', barPosition: 5},
      {name: 'downloading', barPosition: 30},
      {name: 'installing'},
    ];
    const running = resolve(context);
    await Promise.resolve();
    context.editor.fireTimers();
    gate.release();
    await running;
    deepStrictEqual(context.editor.progressRuns[0]?.increments, [30]);
  });

  it('wsl-18: barFromConnector replaces determinateStages', async () => {
    const context = await setup({
      barFromConnector: true,
      determinateStages: true,
    });
    context.connector.phases = [
      {name: 'serverDownloadPercent', percent: 40},
      {name: 'initializing', barPosition: 3},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns[0]?.increments, [undefined, 3]);
  });

  /** A family whose progress takes its title from the connector, and is never asked for another. */
  async function titledSetup(delay?: number): Promise<Setup> {
    return setup({
      titleFromConnector: true,
      startTitle: () => {
        throw new Error('the title is the connector’s');
      },
      ...(delay === undefined ? {} : {progressDelayMilliseconds: delay}),
    });
  }

  it('wsl-18: with titleFromConnector, no progress opens before a stage has carried a title', async () => {
    const context = await titledSetup();
    context.connector.phases = [{name: 'initializing'}];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns.length, 0);
  });

  it('wsl-18: with titleFromConnector and no delay, the progress opens with the title of the first stage that carries one', async () => {
    const context = await titledSetup();
    context.connector.phases = [
      {name: 'initializing'},
      {name: 'downloading', progressTitle: 'Opening WSL'},
    ];
    await resolve(context);
    deepStrictEqual(
      context.editor.progressRuns.map(entry => [entry.title, entry.updates]),
      [['Opening WSL', ['phase downloading']]],
    );
  });

  it('wsl-18: with a delay, a titled stage at 200 ms opens the progress when the delay ends, with the latest text', async () => {
    const context = await titledSetup(1500);
    const gate = releaseGate();
    context.connector.hold = gate.promise;
    const running = resolve(context);
    await Promise.resolve();
    context.connector.emit({
      name: 'initializing',
      progressTitle: 'Opening WSL',
    });
    context.connector.emit({name: 'installing'});
    const before = context.editor.progressRuns.length;
    context.editor.fireTimers();
    gate.release();
    await running;
    deepStrictEqual(
      [
        before,
        context.editor.progressRuns.map(entry => [entry.title, entry.updates]),
      ],
      [0, [['Opening WSL', ['phase installing']]]],
    );
  });

  it('wsl-18: with a delay, a titled stage after the delay opens the progress at once', async () => {
    const context = await titledSetup(1500);
    const gate = releaseGate();
    context.connector.hold = gate.promise;
    const running = resolve(context);
    await Promise.resolve();
    context.editor.fireTimers();
    const before = context.editor.progressRuns.length;
    context.connector.emit({
      name: 'initializing',
      progressTitle: 'Opening WSL',
    });
    const after = context.editor.progressRuns.length;
    gate.release();
    await running;
    deepStrictEqual([before, after], [0, 1]);
  });

  it('wsl-18: with a delay, a connect that ends before it opens no progress, whatever its stages carried', async () => {
    const context = await titledSetup(1500);
    context.connector.phases = [
      {name: 'initializing', progressTitle: 'Opening WSL'},
    ];
    await resolve(context);
    deepStrictEqual(context.editor.progressRuns.length, 0);
  });

  it('wsl-18: a later title does not change the open progress', async () => {
    const context = await titledSetup();
    context.connector.phases = [
      {name: 'initializing', progressTitle: 'First'},
      {name: 'downloading', progressTitle: 'Second'},
    ];
    await resolve(context);
    deepStrictEqual(
      context.editor.progressRuns.map(entry => entry.title),
      ['First'],
    );
  });

  /** The failure of a connect whose progress opened, with the presenter's calls and the progress's end read at each step. */
  async function failedAfterOpen(
    changes: Partial<ResolverOptions>,
    elapsed: boolean,
  ): Promise<{
    context: Setup;
    before: [number, number];
    after: [number, number];
  }> {
    const context = await setup(changes);
    context.connector.answer = FAILURE;
    context.connector.phases = [{name: 'initializing'}];
    if (elapsed) {
      context.connector.during = () => {
        context.editor.fireTimersOf(1000);
      };
    }
    const running = resolve(context).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 0));
    const before: [number, number] = [
      context.presenter.seen.length,
      context.editor.progressEnded,
    ];
    context.editor.fireTimersOf(1000);
    await running;
    return {
      context,
      before,
      after: [context.presenter.seen.length, context.editor.progressEnded],
    };
  }

  it('F-0414 AC-39: a failure 300 ms after the progress opened is presented only after the least time core shows it, and after the progress has ended', async () => {
    const {before, after} = await failedAfterOpen(
      {presentAfterProgressShown: true},
      false,
    );
    deepStrictEqual(
      [before, after],
      [
        [0, 1],
        [1, 1],
      ],
    );
  });

  it('F-0414 AC-39: a failure after the least time core shows the progress is presented as soon as the progress has ended', async () => {
    const {before} = await failedAfterOpen(
      {presentAfterProgressShown: true},
      true,
    );
    deepStrictEqual(before, [1, 1]);
  });

  it('F-0414 AC-39: a failure before the progress opened is presented at once, and no timer of that time is started', async () => {
    const context = await setup({
      progressDelayMilliseconds: 500,
      presentAfterProgressShown: true,
    });
    context.connector.answer = FAILURE;
    await resolve(context).catch(() => undefined);
    deepStrictEqual(
      [
        context.presenter.seen.length,
        context.editor.progressRuns.length,
        context.editor.timers.filter(timer => timer.milliseconds === 1000)
          .length,
      ],
      [1, 0, 0],
    );
  });

  it('F-0414 AC-39: a success after the progress opened does not wait for that time, and stops its timer', async () => {
    const context = await setup({presentAfterProgressShown: true});
    context.connector.phases = [{name: 'initializing'}];
    await resolve(context);
    deepStrictEqual(
      context.editor.timers.filter(
        timer => timer.milliseconds === 1000 && timer.live,
      ).length,
      0,
    );
  });

  it('F-0414 AC-39: without presentAfterProgressShown the failure is presented as soon as the progress has ended, and no timer of that time is started', async () => {
    const {before, context} = await failedAfterOpen({}, false);
    deepStrictEqual(
      [
        before,
        context.editor.timers.filter(timer => timer.milliseconds === 1000)
          .length,
      ],
      [[1, 1], 0],
    );
  });

  /** The failure the presenter is asked about, as the order of the failure mapping sends it there. */
  async function presented(
    changes: Partial<ResolverOptions>,
    outcome: PresenterOutcome = 'handled',
  ): Promise<{context: Setup; progressEndedWhilePresenting: number}> {
    const context = await setup(changes);
    context.connector.answer = FAILURE;
    context.connector.phases = [{name: 'initializing'}];
    context.presenter.outcome = outcome;
    const gate = releaseGate();
    context.presenter.gate = gate.promise;
    const running = resolve(context).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 0));
    const progressEndedWhilePresenting = context.editor.progressEnded;
    gate.release();
    // A closeRemote answer leaves the resolve pending, so it is waited for only as long as the other answers need.
    await settledWithin(running);
    return {context, progressEndedWhilePresenting};
  }

  it('wsl-18: with presentInsideProgress, the progress is still open while the presenter has not answered, and ends after it', async () => {
    const {context, progressEndedWhilePresenting} = await presented({
      presentInsideProgress: true,
    });
    deepStrictEqual(
      [progressEndedWhilePresenting, context.editor.progressEnded],
      [0, 1],
    );
  });

  it('(con4-presenter-inside) with the family’s presentInsideProgress, the progress is still open while the presenter has not answered', async () => {
    const {progressEndedWhilePresenting} = await presented({
      presentInsideProgress: WSL_RESOLVER_OPTIONS.presentInsideProgress,
    });
    deepStrictEqual(progressEndedWhilePresenting, 0);
  });

  it('wsl-18: without presentInsideProgress, the progress has ended before the presenter answers', async () => {
    const {progressEndedWhilePresenting} = await presented({});
    deepStrictEqual(progressEndedWhilePresenting, 1);
  });

  it('wsl-18: with presentInsideProgress, each answer of the presenter is acted on as before', async () => {
    const answers: PresenterOutcome[] = ['handled', 'reload', 'closeRemote'];
    const results: string[][] = [];
    for (const answer of answers) {
      const {context} = await presented({presentInsideProgress: true}, answer);
      results.push(context.editor.actions);
    }
    deepStrictEqual(results, [[], ['reload'], ['closeRemote']]);
  });

  it('wsl-18: with presentInsideProgress, a connector that throws is presented inside the progress too', async () => {
    const context = await setup({presentInsideProgress: true});
    context.connector.failure = new Error('the connector broke');
    context.connector.phases = [{name: 'initializing'}];
    await failureOf(context);
    deepStrictEqual(
      context.presenter.seen.map(failed => failed.reason),
      [{text: 'the connector broke'}],
    );
  });

  it('wsl-18: with presentInsideProgress, a failure the presenter is not asked about is mapped as before', async () => {
    const context = await setup({presentInsideProgress: true});
    context.connector.answer = {...FAILURE, retryable: true};
    deepStrictEqual(
      [await failureOf(context), context.presenter.seen.length],
      ['temporarilyNotAvailable: Could not reach the host.', 0],
    );
  });
});

describe('the resolver host: the outer authority’s exec server (card wsl-38)', () => {
  const OUTER = {name: 'outer'};
  const LATER = {name: 'later'};

  it('wsl-38: a resolve whose context carries an exec server gives the connector that same object', async () => {
    const context = await setup();
    await resolverOf(context.editor).resolve(AUTHORITY, {
      resolveAttempt: 1,
      execServer: OUTER,
    });
    deepStrictEqual(context.connector.inputs[0]?.execServer === OUTER, true);
  });

  it('F-0705 AC-26: a container authority handed with an exec server and no outer hop takes the outer hop that the window’s own folder still has', async () => {
    const context = await setup({family: 'dev-container'});
    context.editor.workspace =
      'vscode-remote://dev-container%2B7b7d@ssh-remote%2Bengine-host/volume';
    await resolverOf(context.editor).resolve('dev-container+7b7d', {
      resolveAttempt: 1,
      execServer: OUTER,
    });
    deepStrictEqual(context.connector.inputs[0]?.target, {
      payload: '7b7d',
      outer: {
        family: 'ssh-remote',
        target: {kind: 'plain', text: 'engine-host'},
        rawHostString: 'engine-host',
      },
    });
  });

  /** The targets the connector gets for each `[window authority, handed authority, exec server]`, in a window with no folder. */
  async function targetsInFolderlessWindow(
    cases: ReadonlyArray<
      readonly [string | undefined, string, typeof OUTER | undefined]
    >,
  ): Promise<unknown[]> {
    const seen: unknown[] = [];
    for (const [authority, handed, execServer] of cases) {
      const context = await setup({family: 'attached-container'});
      context.editor.workspace = undefined;
      context.editor.authority = authority;
      await resolverOf(context.editor).resolve(handed, {
        resolveAttempt: 1,
        ...(execServer === undefined ? {} : {execServer}),
      });
      seen.push(context.connector.inputs[0]?.target);
    }
    return seen;
  }

  const ENGINE_HOST_ATTACHED = 'attached-container+7b7d@ssh-remote+engine-host';

  it('F-0601 AC-25: a container authority handed with an exec server, in a window with no folder whose own authority is that one followed by an outer hop, takes that hop', async () => {
    deepStrictEqual(
      await targetsInFolderlessWindow([
        [ENGINE_HOST_ATTACHED, 'attached-container+7b7d', OUTER],
      ]),
      [
        {
          payload: '7b7d',
          outer: {
            family: 'ssh-remote',
            target: {kind: 'plain', text: 'engine-host'},
            rawHostString: 'engine-host',
          },
        },
      ],
    );
  });

  it('F-0601 AC-25: a window authority that is not the handed one followed by a hop, or has no hop, or no exec server was handed, leaves the target as the editor gave it', async () => {
    deepStrictEqual(
      await targetsInFolderlessWindow([
        [
          'attached-container+aaaa@ssh-remote+engine-host',
          'attached-container+7b7d',
          OUTER,
        ],
        ['attached-container+7b7d', 'attached-container+7b7d', OUTER],
        [ENGINE_HOST_ATTACHED, 'attached-container+7b7d', undefined],
        [
          'dev-container+7b7d@ssh-remote+engine-host',
          'attached-container+7b7d',
          OUTER,
        ],
        [undefined, 'attached-container+7b7d', OUTER],
      ]),
      Array(5).fill({payload: '7b7d'}),
    );
  });

  it('F-0705 AC-26: with no exec server, a folder that has no outer hop, or one that is not a URI, the target stays as the editor gave it', async () => {
    const seen: unknown[] = [];
    for (const [workspace, execServer] of [
      [
        'vscode-remote://dev-container%2B7b7d@ssh-remote%2Bengine-host/volume',
        undefined,
      ],
      ['vscode-remote://dev-container%2B7b7d/volume', OUTER],
      ['/home/user/project', OUTER],
      ['vscode-remote://dev-container%2B7b7d@%E0%A4%A/volume', OUTER],
      ['vscode-remote://ssh-remote%2Bengine-host/volume', OUTER],
      [undefined, OUTER],
    ] as const) {
      const context = await setup({family: 'dev-container'});
      context.editor.workspace = workspace;
      await resolverOf(context.editor).resolve('dev-container+7b7d', {
        resolveAttempt: 1,
        ...(execServer === undefined ? {} : {execServer}),
      });
      seen.push(context.connector.inputs[0]?.target);
    }
    deepStrictEqual(seen, Array(6).fill({payload: '7b7d'}));
  });

  const ENGINE_HOST_OUTER = {
    family: 'ssh-remote',
    target: {kind: 'plain', text: 'engine-host'},
    rawHostString: 'engine-host',
  };

  it('F-0705 AC-26: an authority that already has an outer hop keeps it, whatever the window’s folder has', async () => {
    const context = await setup({family: 'dev-container'});
    context.editor.workspace =
      'vscode-remote://dev-container%2B7b7d@ssh-remote%2Bengine-host/volume';
    await resolverOf(context.editor).resolve(
      'dev-container+7b7d@ssh-remote+other',
      {resolveAttempt: 1, execServer: OUTER},
    );
    deepStrictEqual(context.connector.inputs[0]?.target, {
      payload: '7b7d',
      outer: {
        ...ENGINE_HOST_OUTER,
        target: {kind: 'plain', text: 'other'},
        rawHostString: 'other',
      },
    });
  });

  it('F-0705 AC-26: a window folder of another container family, a malformed one and one whose escape is bad leave the target as the editor gave it', async () => {
    const seen: unknown[] = [];
    for (const workspace of [
      'vscode-remote://attached-container%2B7b7d@ssh-remote%2Bengine-host/volume',
      'vscode-remote://nonsense%2B7b7d@ssh-remote%2Bengine-host/volume',
      'vscode-remote://dev-container+7b7d@ssh-remote+engine-host%E0%A4%A/volume',
    ]) {
      const context = await setup({family: 'dev-container'});
      context.editor.workspace = workspace;
      await resolverOf(context.editor).resolve('dev-container+7b7d', {
        resolveAttempt: 1,
        execServer: OUTER,
      });
      seen.push(context.connector.inputs[0]?.target);
    }
    deepStrictEqual(seen, Array(3).fill({payload: '7b7d'}));
  });

  it('wsl-38: a resolve without one gives the connector an input with no execServer key', async () => {
    const context = await setup();
    await resolve(context);
    deepStrictEqual('execServer' in (context.connector.inputs[0] ?? {}), false);
  });

  it('wsl-38: a later attempt with another exec server gives the connector the new one, never the first', async () => {
    const context = await setup();
    await resolverOf(context.editor).resolve(AUTHORITY, {
      resolveAttempt: 1,
      execServer: OUTER,
    });
    await resolverOf(context.editor).resolve(AUTHORITY, {
      resolveAttempt: 2,
      execServer: LATER,
    });
    deepStrictEqual(
      context.connector.inputs.map(input => input.execServer),
      [OUTER, LATER],
    );
  });

  it('wsl-38: a later attempt without one carries none from the attempt before', async () => {
    const context = await setup();
    await resolverOf(context.editor).resolve(AUTHORITY, {
      resolveAttempt: 1,
      execServer: OUTER,
    });
    await resolve(context, AUTHORITY, 2);
    deepStrictEqual('execServer' in (context.connector.inputs[1] ?? {}), false);
  });

  it('wsl-38: resolveExecServer with an exec server in its context gives the connector’s execServer the same field', async () => {
    const context = await execScene();
    await resolverOf(context.editor).resolveExecServer?.(AUTHORITY, {
      resolveAttempt: 1,
      execServer: OUTER,
    });
    deepStrictEqual(context.served.execInputs[0]?.execServer === OUTER, true);
  });
});
