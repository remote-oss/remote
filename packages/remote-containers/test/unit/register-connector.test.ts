import {deepStrictEqual} from 'node:assert';
import {
  type ConnectPhase,
  type Connected,
  type ContainerTarget,
  type DecodedTarget,
  encodeAuthority,
  type Failed,
  type ProgressRequest,
  type ResourceLabelFormatter,
} from 'lib-authority';
import {recordingResolverEditor} from 'lib-authority/testing/recording-resolver-editor';
import type {CommandHost} from 'lib-identifiers';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {k8sPayloadOf} from '../../src/attach/k8s-payload.ts';
import {attachedPayloadOf} from '../../src/attach/payload.ts';
import {devContainerPayloadOf} from '../../src/authority/payload.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';
import {
  containerSetupFailed,
  containerUnusable,
  type FailedContainer,
} from '../../src/connect/failures.ts';
import {inertRecoveryPorts} from './inert-recovery-ports.ts';
import type {ContainerConnector} from '../../src/connect/connector.ts';
import type {VolumeFacts} from '../../src/connect/recent-label.ts';
import type {DeclaredPorts} from '../../src/ports/declared-forwards.ts';
import {
  labelledTarget,
  registerContainerResolver,
} from '../../src/connect/register-connector.ts';

const AUTHORITY = encodeAuthority({
  family: 'dev-container',
  target: {payload: '7b7d'},
  rawHostString: '7b7d',
});

const CONNECTED: Connected = {
  address: {host: '127.0.0.1', port: 4321},
  connectionToken: 'token',
  extensionHostEnv: {},
  environmentTunnels: [],
  trusted: false,
};

/** The registration over fakes. */
async function registered(
  options: {
    resolversGranted?: boolean;
    failure?: Failed;
    /** What each connect answers in turn; the last answer is repeated. */
    answers?: Array<Connected | Failed>;
    /** What the user does with a failure dialog: a button, Escape, or leaves it open until `closeDialog`. */
    dialog?: {button: string} | 'escape' | 'open';
    identity?: {name: string | undefined; context: string | undefined};
    /** What the connector says its latest attempt read from the configuration. */
    attemptIdentity?: {name: string | undefined; context: string | undefined};
    /** The SSH host alias the window's engine was routed through. */
    routedAlias?: string;
    /** The container the connector says its last connect found. */
    failedContainer?: FailedContainer;
    canonical?: (
      authority: string,
      path: string,
    ) => Promise<string | undefined>;
    /** The ports the connector says the connection declares. */
    ports?: DeclaredPorts;
    /** The editor's registration of the resolver throws, as it does when the proposal is not enabled. */
    registerThrows?: boolean;
    /** What the profile's global state holds of the names it connected. */
    known?: Record<string, unknown>;
    /** What the state's update rejects with. */
    updateRejection?: unknown;
    /** The URI of the folder the window opened. */
    workspace?: string;
    /** Whether the open that led to the connect asked for no Open Recent entry. */
    noRecentEntry?: boolean;
    /** What the connector says its latest volume connect found of the volume. */
    volumeFacts?: VolumeFacts;
  } = {},
) {
  const warned: string[] = [];
  const memento: Record<string, unknown> = {...options.known};
  const stored: string[] = [];
  const answers = [...(options.answers ?? [])];
  let identity = options.identity;
  const dialogHold: {close: (choice: string | undefined) => void} = {
    close: () => undefined,
  };
  const events: string[] = [];
  const forwarded: Array<DeclaredPorts | undefined> = [];
  /** The forwarder's settling and the connector's completion of the port attributes, in the order they happened. */
  const afterForwards: string[] = [];
  const shown: string[][] = [];
  const requests: ProgressRequest[] = [];
  let portsViewCalls = 0;
  const formatters: ResourceLabelFormatter[] = [];
  /** The suffixes registered when each connect began. */
  const suffixesAtConnect: string[][] = [];
  const disposed: string[] = [];
  const recentAdded: string[] = [];
  /** The payloads the connect asked the hand-off of an open with no entry for. */
  const handoffAsked: string[] = [];
  /** What the recovery window was asked to do, in order. */
  const recoveryCalls: string[] = [];
  const commands = new Map<string, () => unknown>();
  const recording = recordingResolverEditor(events, {
    windowId: 'window-1',
    ...(options.workspace === undefined ? {} : {workspace: options.workspace}),
  });
  const listeners: Array<(phase: ConnectPhase) => void> = [];
  let connectCount = 0;
  const connector: ContainerConnector = {
    connect: () => {
      connectCount += 1;
      suffixesAtConnect.push(
        formatters.map(formatter => formatter.formatting.workspaceSuffix),
      );
      for (const listener of listeners) {
        listener({name: 'installing'});
      }
      // The progress opens after its delay, which a connect that lasts has passed.
      recording.fireTimers();
      return Promise.resolve(
        (answers.length > 1 ? answers.shift() : answers[0]) ??
          options.failure ??
          CONNECTED,
      );
    },
    cancel: () => undefined,
    onHeldChanged: () => () => undefined,
    revealDetails: () => undefined,
    heldConnection: () => undefined,
    announceShutdown: () => undefined,
    leaveShutdown: () => Promise.resolve(),
    handOverShutdown: () => Promise.resolve(),
    releaseHandOverShutdown: () => Promise.resolve(),
    attachedContainer: () => undefined,
    routedAlias: () => options.routedAlias,
    startAttachedContainer: () => Promise.resolve(false),
    failedContainer: () => options.failedContainer,
    heldIdentity: () => identity,
    attemptIdentity: () => options.attemptIdentity,
    volumeFacts: () => options.volumeFacts,
    heldPorts: () => options.ports,
    clearRequireLocalPort: () => {
      afterForwards.push('requireLocalPort cleared');
      return Promise.resolve();
    },
    restoreRequireLocalPort: () => {
      afterForwards.push('requireLocalPort restored');
      return Promise.resolve();
    },
    canonicalPathOf: options.canonical ?? (() => Promise.resolve(undefined)),
    onPhase: listener => {
      listeners.push(listener);
      return () => undefined;
    },
    onTransportLost: () => () => undefined,
    onTransportClosed: () => () => undefined,
  };
  const host: CommandHost = {
    registerCommand: (commandId, callback) => {
      commands.set(commandId, callback);
      return {
        dispose: () => {
          disposed.push(commandId);
        },
      };
    },
    showOutOfContext: () => undefined,
  };
  const thrown: string[] = [];
  const result = await registerContainerResolver(
    {
      resolverEditor: {
        ...recording.editor,
        ...(options.registerThrows === true
          ? {
              registerRemoteAuthorityResolver: () => {
                throw new Error('the resolvers proposal is not enabled');
              },
            }
          : {}),
        progress: {
          withProgress: (request, task) => {
            requests.push(request);
            return recording.editor.progress.withProgress(request, task);
          },
        },
      },
      labels: {
        registerResourceLabelFormatter: formatter => {
          formatters.push(formatter);
          return {
            dispose: () => {
              disposed.push('label');
            },
          };
        },
      },
      commands: host,
      knownNames: {
        get: key => memento[key],
        update: (key, value) => {
          if ('updateRejection' in options) {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a row rejects with a text on purpose, as a port of the editor may
            return Promise.reject(options.updateRejection);
          }
          memento[key] = value;
          return Promise.resolve();
        },
      },
      noRecentEntry: payload => {
        handoffAsked.push(payload);
        return options.noRecentEntry === true;
      },
      recentLabel: {
        homeFolder: () => '/home/al',
        windowEntry: () => ({
          type: 'folder',
          uri: 'vscode-remote://dev-container%2B7b7d/workspaces/w',
          remoteAuthority: 'dev-container+7b7d',
        }),
        recentEntries: () => Promise.resolve([]),
        addEntry: entry => {
          recentAdded.push(entry.label);
          return Promise.resolve();
        },
      },
      recovery: {
        global: {get: () => undefined, update: () => Promise.resolve()},
        show: (message, buttons) => {
          recoveryCalls.push(`show ${message} | ${buttons.join(' | ')}`);
          return Promise.resolve(undefined);
        },
        reopen: () => Promise.resolve(),
        exists: address => {
          recoveryCalls.push(`exists ${address}`);
          return Promise.resolve(false);
        },
        wait: () => Promise.resolve(),
        openPreview: () => Promise.resolve(),
        takeLog: () => undefined,
        logExists: () => Promise.resolve(false),
        openLog: () => Promise.resolve(),
        translate: template => template,
        logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
      },
      presenter: inertRecoveryPorts({
        storePausedRetry: containerId => {
          stored.push(containerId);
          return Promise.resolve();
        },
        showError: (message, detail, buttons) => {
          shown.push(buttons.map(button => button.title));
          if (options.dialog === 'open') {
            return new Promise<string | undefined>(resolve => {
              dialogHold.close = resolve;
            });
          }
          return Promise.resolve(
            options.dialog === 'escape'
              ? undefined
              : (options.dialog?.button ?? 'Retry'),
          );
        },
      }),
      translate: template => template,
      forwarder: {
        forward: async (declared, attributes) => {
          forwarded.push(declared);
          await attributes.clear();
          afterForwards.push('forwards settled');
          await attributes.restore();
        },
      },
      portsView: {
        enablePortsView: () => {
          portsViewCalls += 1;
          return Promise.resolve();
        },
      },
    },
    connector,
    {
      resolversGranted: options.resolversGranted ?? true,
      logger: {
        ...createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
        warn: message => {
          warned.push(message);
        },
      },
    },
  ).catch((caught: unknown) => {
    thrown.push(caught instanceof Error ? caught.message : String(caught));
    return {
      registration: 'proposalMissing' as const,
      lastResolve: () => 'none' as const,
      dispose: () => undefined,
    };
  });
  return {
    connects: () => connectCount,
    suffixesAtConnect,
    thrown,
    result,
    events,
    forwarded,
    afterForwards,
    shown,
    portsViewCalls: () => portsViewCalls,
    requests,
    formatters,
    disposed,
    commands,
    recording,
    warned,
    memento,
    stored,
    recentAdded,
    handoffAsked,
    recoveryCalls,
    identify: (next: typeof identity) => {
      identity = next;
    },
    closeDialog: (choice: string | undefined) => {
      dialogHold.close(choice);
    },
  };
}

/** The authority of a window whose folder is known, so the dialog offers Edit. */
const FOLDER_PAYLOAD = devContainerPayloadOf({
  kind: 'folder',
  hostPath: '/w',
  localDocker: false,
  configFile: {
    $mid: 1,
    path: '/w/.devcontainer/devcontainer.json',
    scheme: 'file',
  },
});
const FOLDER_AUTHORITY = encodeAuthority({
  family: 'dev-container',
  target: {payload: FOLDER_PAYLOAD},
  rawHostString: FOLDER_PAYLOAD,
});

/** Resolves the window's authority as attempt `attempt` and waits for it to settle, whatever its end. */
async function settledResolve(
  seen: Awaited<ReturnType<typeof registered>>,
  attempt: number,
  authority = AUTHORITY,
  execServer?: object,
): Promise<void> {
  await seen.recording
    .registered()
    ?.resolve(authority, {
      resolveAttempt: attempt,
      ...(execServer === undefined ? {} : {execServer}),
    })
    .catch(() => undefined);
}

/** The workspace suffix of each label formatter registered so far. */
function suffixesOf(seen: Awaited<ReturnType<typeof registered>>): string[] {
  return seen.formatters.map(formatter => formatter.formatting.workspaceSuffix);
}

/** The profile's record of a folder it connected as `Proj`. */
const KNOWN_PROJ = {
  'remote-oss.remote-containers.connectedNames': {
    '/w#/w/.devcontainer/devcontainer.json': {
      name: 'Proj',
      context: undefined,
    },
  },
};

describe('the registration of the container connector (card containers-08)', () => {
  it('F-0601 AC-1 (c163-dev-container-decodes): the dev-container authority decodes only its own payloads: one that reads as an attached container is malformed, and the connector is never reached', async () => {
    const attached = encodeAuthority({
      family: 'dev-container',
      target: {payload: attachedPayloadOf({containerName: '/x'})},
      rawHostString: 'x',
    });
    const crafted = await registered();
    await settledResolve(crafted, 1, attached);
    const plain = await registered();
    await settledResolve(plain, 1);
    deepStrictEqual([crafted.connects(), plain.connects()], [0, 1]);
  });

  it('F-0604 AC-35 (c191-dev-container-pod): a pod payload on the dev-container authority is malformed too, valid or with a member that fails its name rule, and the connector is never reached', async () => {
    const podTarget = {
      context: 'kind-lab',
      podname: 'web-1',
      namespace: 'default',
      name: 'app',
      image: 'nginx',
    };
    const authorities = [
      podTarget,
      {...podTarget, namespace: '--context=other'},
    ].map(target =>
      encodeAuthority({
        family: 'dev-container',
        target: {payload: k8sPayloadOf(target)},
        rawHostString: 'x',
      }),
    );
    const crafted = await registered();
    for (const authority of authorities) {
      await settledResolve(crafted, 1, authority);
    }
    deepStrictEqual(crafted.connects(), 0);
  });

  it('F-1101 AC-1, AC-22: every resolve that settles connected hands the connection’s ports to the forwarder', async () => {
    const ports = {
      forwardPorts: [3000],
      portsAttributes: undefined,
      otherPortsAttributes: undefined,
    };
    const seen = await registered({ports});
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 2});
    deepStrictEqual(seen.forwarded, [ports, ports]);
  });

  it('F-1101 AC-7: the connection’s requireLocalPort is cleared before the declared forwards and restored after them, once for each resolve', async () => {
    const seen = await registered({
      ports: {
        forwardPorts: [3000],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
    });
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 2});
    await new Promise(resolve => setTimeout(resolve, 0));
    deepStrictEqual(seen.afterForwards, [
      'requireLocalPort cleared',
      'forwards settled',
      'requireLocalPort restored',
      'requireLocalPort cleared',
      'forwards settled',
      'requireLocalPort restored',
    ]);
  });

  it('F-1101 AC-1: a resolve that fails forwards nothing', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
    });
    await settledResolve(seen, 1);
    deepStrictEqual(seen.forwarded, []);
  });

  it('F-1102 duty 2: the resolver gives core no tunnel factory, no tunnel features and no candidatePortSource, and the window sets forwardedPortsViewEnabled once connected', async () => {
    const connectedRow = await registered();
    await settledResolve(connectedRow, 1);
    const failedRow = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
    });
    await settledResolve(failedRow, 1);
    deepStrictEqual(
      [connectedRow.portsViewCalls(), failedRow.portsViewCalls()],
      [1, 0],
    );
  });

  it('F-0106 BR-13 (card containers-151): a connection the connector calls trusted reaches core trusted, and a folder’s does not', async () => {
    const seen = await registered({
      answers: [{...CONNECTED, trusted: true}, CONNECTED],
    });
    const results = [
      await seen.recording
        .registered()
        ?.resolve(AUTHORITY, {resolveAttempt: 1}),
      await seen.recording
        .registered()
        ?.resolve(AUTHORITY, {resolveAttempt: 2}),
    ];
    deepStrictEqual(
      results.map(result =>
        typeof result === 'object' && 'isTrusted' in result
          ? result.isTrusted
          : 'absent',
      ),
      [true, 'absent'],
    );
  });

  it('contracts §3.2: the resolver of dev-container is registered when the editor grants the proposal', async () => {
    const seen = await registered();
    deepStrictEqual(
      [seen.result.registration, seen.events],
      ['registered', ['register dev-container']],
    );
  });

  it('contracts §3.2: the registration says how the last resolve ended: none before one and without a resolver, then succeeded or failed', async () => {
    const connected = await registered();
    const before = connected.result.lastResolve();
    await settledResolve(connected, 1);
    const failing = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
    });
    await settledResolve(failing, 1);
    deepStrictEqual(
      [
        before,
        connected.result.lastResolve(),
        failing.result.lastResolve(),
        (await registered({resolversGranted: false})).result.lastResolve(),
      ],
      ['none', 'succeeded', 'failed', 'none'],
    );
  });

  it('brief ruling 9: without the resolvers grant the registration reports the missing proposal and registers nothing', async () => {
    const seen = await registered({resolversGranted: false});
    deepStrictEqual(
      [seen.result.registration, seen.events, [...seen.commands.keys()]],
      ['proposalMissing', [], []],
    );
  });

  it('F-0408 BR-12: the progress starts with the S087 link and offers no Cancel', async () => {
    const seen = await registered();
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    deepStrictEqual(
      seen.requests.map(request => [request.title, request.cancellable]),
      [
        [
          '[Connecting to Dev Container (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")',
          false,
        ],
      ],
    );
  });

  it('containers-116, #4037: the progress waits half a second, and a stage told before it opens waits 300 ms more: the resolver’s timers are 500 ms, 300 ms and the close wait', async () => {
    const seen = await registered();
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    deepStrictEqual(
      seen.events.filter(event => event.startsWith('timer')),
      ['timer 500', 'timer 1000', 'timer 300', 'timer 2000'],
    );
  });

  it('F-0503 AC-2 (our half), containers-55: a stage the connector reports is the message after the title, which core joins with a colon, and the progress is determinate while it shows (increment 0)', async () => {
    const seen = await registered();
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    deepStrictEqual(
      seen.events.filter(event => event.startsWith('phase')),
      ['phase Installing server +0'],
    );
  });

  it('F-0504 AC-1: after the first resolve settles connected the label is registered once, with the window’s suffix', async () => {
    const seen = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    deepStrictEqual(
      seen.formatters.map(formatter => [
        formatter.authority,
        formatter.formatting.workspaceSuffix,
      ]),
      [['dev-container+7b7d', 'Dev Container: Proj']],
    );
  });

  /** The authority of a volume window; `inspectVolume` says whether it explores the volume. */
  function volumeAuthorityOf(inspectVolume: boolean): string {
    const payload = volumePayloadOf({
      kind: 'volume',
      repositoryPath: '',
      volumeName: 'data',
      folder: 'volume',
      inspectVolume,
    });
    return encodeAuthority({
      family: 'dev-container',
      target: {payload},
      rawHostString: payload,
    });
  }

  it('F-0705 AC-7 (card #3988): a window that explores a volume is labelled Inspect Volume when its resolve begins, before the connect reports anything', async () => {
    const seen = await registered();
    await settledResolve(seen, 1, volumeAuthorityOf(true));
    deepStrictEqual(seen.suffixesAtConnect, [['Inspect Volume']]);
  });

  it('F-0705 AC-26: the label of a window nested in an SSH window names the authority with its outer hop, as the editor’s window has it, whether the editor handed the hop over or left it to the resolve', () => {
    const outer: DecodedTarget = {
      family: 'ssh-remote',
      target: {kind: 'plain', text: 'engine-host'},
      rawHostString: 'engine-host',
    };
    function labelled(target: ContainerTarget, rawHostString: string): string {
      return labelledTarget({family: 'dev-container', target, rawHostString})
        .rawHostString;
    }
    deepStrictEqual(
      [
        labelled({payload: '7b7d', outer}, '7b7d'),
        labelled({payload: '7b7d', outer}, '7b7d@ssh-remote+engine-host'),
        labelled({payload: '7b7d'}, '7b7d'),
      ],
      ['7b7d@ssh-remote+engine-host', '7b7d@ssh-remote+engine-host', '7b7d'],
    );
  });

  /** The URI of a folder of the window whose authority is `authority` nested in the SSH window of `engine-host`. */
  function nestedWorkspaceOf(authority: string): string {
    return `vscode-remote://${encodeURIComponent(`${authority}@ssh-remote+engine-host`)}/volume`;
  }

  it('F-0705 AC-26: each label a window nested in an SSH window registers, the explore one at its resolve, the one when it settles connected and the one of a disconnected window, names its authority with the outer hop', async () => {
    const exploring = await registered({
      workspace: nestedWorkspaceOf(volumeAuthorityOf(true)),
    });
    await settledResolve(exploring, 1, volumeAuthorityOf(true), {});
    const settled = await registered({
      identity: {name: 'Proj', context: undefined},
      workspace: nestedWorkspaceOf(FOLDER_AUTHORITY),
    });
    await settledResolve(settled, 1, FOLDER_AUTHORITY, {});
    const disconnected = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      attemptIdentity: {name: 'Proj', context: undefined},
      workspace: nestedWorkspaceOf(FOLDER_AUTHORITY),
    });
    await settledResolve(disconnected, 1, FOLDER_AUTHORITY, {});
    deepStrictEqual(
      [exploring, settled, disconnected].map(seen =>
        seen.formatters.map(formatter => formatter.authority),
      ),
      [
        Array(2).fill(`${volumeAuthorityOf(true)}@ssh-remote+engine-host`),
        [`${FOLDER_AUTHORITY}@ssh-remote+engine-host`],
        [`${FOLDER_AUTHORITY}@ssh-remote+engine-host`],
      ],
    );
  });

  it('F-0705 AC-7 (card #3988): a volume window that does not explore, and a folder window, have no label when their resolve begins', async () => {
    const clone = await registered();
    await settledResolve(clone, 1, volumeAuthorityOf(false));
    const folder = await registered();
    await settledResolve(folder, 1, FOLDER_AUTHORITY);
    deepStrictEqual(
      [clone.suffixesAtConnect, folder.suffixesAtConnect],
      [[[]], [[]]],
    );
  });

  it('F-0705 AC-7 (card #3988): a second resolve of an exploring window removes the label of the first before it registers its own', async () => {
    const seen = await registered({failure: containerSetupFailed()});
    await settledResolve(seen, 1, volumeAuthorityOf(true));
    await settledResolve(seen, 2, volumeAuthorityOf(true));
    deepStrictEqual(
      [
        seen.formatters.length,
        seen.disposed.filter(each => each === 'label').length,
      ],
      [2, 1],
    );
  });

  it('F-0705 AC-30 (card #4638): an exploring window whose connect failed and whose dialog is left by More Actions... drops its Inspect Volume label, and nothing is registered in its place', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'More Actions...'},
    });
    await settledResolve(seen, 1, volumeAuthorityOf(true));
    deepStrictEqual(
      [suffixesOf(seen), seen.disposed],
      [['Inspect Volume'], ['label']],
    );
  });

  it('F-0705 AC-7, AC-30 (card #4638): a Retry of such a window registers Inspect Volume again', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'More Actions...'},
    });
    await settledResolve(seen, 1, volumeAuthorityOf(true));
    await settledResolve(seen, 2, volumeAuthorityOf(true));
    deepStrictEqual(
      [suffixesOf(seen), seen.disposed],
      [
        ['Inspect Volume', 'Inspect Volume'],
        ['label', 'label'],
      ],
    );
  });

  /** The authority of the recovery window of the volume `data`, or of an exploring one. */
  function recoveryAuthorityOf(recovery: boolean): string {
    const payload = volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://github.com/o/r',
      volumeName: 'data',
      folder: 'r',
      inspectVolume: true,
      ...(recovery ? {recovery: true as const} : {}),
    });
    return encodeAuthority({
      family: 'dev-container',
      target: {payload},
      rawHostString: payload,
    });
  }

  it('F-0410 AC-16 (c4403-part): a recovery window is labelled Recovery Container when its resolve begins and again when it connects, and an exploring window keeps Inspect Volume', async () => {
    const recovery = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(recovery, 1, recoveryAuthorityOf(true));
    const exploring = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(exploring, 1, recoveryAuthorityOf(false));
    deepStrictEqual(
      [
        recovery.suffixesAtConnect,
        suffixesOf(recovery),
        exploring.suffixesAtConnect,
        suffixesOf(exploring),
      ],
      [
        [['Recovery Container']],
        ['Recovery Container', 'Recovery Container'],
        [['Inspect Volume']],
        ['Inspect Volume', 'Dev Container: Proj'],
      ],
    );
  });

  /** What a window that connected as an exploring window shows after a second resolve, of an exploring authority or not, fails. */
  async function afterConnectedThenFailed(
    secondExplores: boolean,
  ): Promise<[string[], string[]]> {
    const seen = await registered({
      answers: [CONNECTED, containerSetupFailed()],
      dialog: {button: 'More Actions...'},
    });
    await settledResolve(seen, 1, volumeAuthorityOf(true));
    await settledResolve(seen, 2, volumeAuthorityOf(secondExplores));
    return [suffixesOf(seen), seen.disposed];
  }

  it('F-0705 AC-30 (card #4638): a label that a connected resolve put in place of the explored one stays when a later settle fails', async () => {
    deepStrictEqual(await afterConnectedThenFailed(false), [
      ['Inspect Volume', 'Dev Container'],
      ['label'],
    ]);
  });

  it('F-0705 AC-38 (card #4638): an exploring window that connected keeps Inspect Volume when core’s reconnect resolves it again and the resolve fails', async () => {
    deepStrictEqual(await afterConnectedThenFailed(true), [
      ['Inspect Volume', 'Dev Container', 'Inspect Volume'],
      ['label', 'label'],
    ]);
  });

  it('F-0705 AC-30 (card #4638): a volume window that does not explore registers no label either, and disposes none, so the manifest formatter titles it', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'More Actions...'},
    });
    await settledResolve(seen, 1, volumeAuthorityOf(false));
    deepStrictEqual([suffixesOf(seen), seen.disposed], [[], []]);
  });

  it('F-0410 AC-16 (c4403-part): a recovery window that connects opens its configuration and shows the notice; any other window does neither', async () => {
    const recovery = await registered();
    await settledResolve(recovery, 1, recoveryAuthorityOf(true));
    const folder = await registered();
    await settledResolve(folder, 1, FOLDER_AUTHORITY);
    deepStrictEqual(
      [recovery.recoveryCalls.length > 0, folder.recoveryCalls],
      [true, []],
    );
  });

  it('F-0504 AC-3: a connection with no name gets the plain suffix', async () => {
    const seen = await registered();
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    deepStrictEqual(
      seen.formatters.map(formatter => formatter.formatting.workspaceSuffix),
      ['Dev Container'],
    );
  });

  it('contracts §3.2: disposing removes the label, and a label that comes after is not registered', async () => {
    const seen = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await seen.recording.registered()?.resolve(AUTHORITY, {resolveAttempt: 1});
    seen.result.dispose();
    deepStrictEqual(seen.disposed, ['label']);
  });

  it('contracts §3.2: disposing before the first resolve registers no label later', async () => {
    const seen = await registered();
    seen.result.dispose();
    await seen.recording
      .registered()
      ?.resolve(AUTHORITY, {resolveAttempt: 1})
      .catch(() => undefined);
    deepStrictEqual(seen.formatters, []);
  });

  it('contracts §3.2: register-connector passes the mapping and the log', async () => {
    const asked: string[] = [];
    const answering = await registered({
      canonical: (authority, path) => {
        asked.push(`${authority}${path}`);
        return Promise.resolve('/home/u/proj');
      },
    });
    const failing = await registered({
      canonical: () => Promise.reject(new Error('boom')),
    });
    deepStrictEqual(
      [
        await answering.recording
          .registered()
          ?.canonicalPath?.(AUTHORITY, '/workspaces/proj'),
        asked,
        await failing.recording
          .registered()
          ?.canonicalPath?.(AUTHORITY, '/workspaces/proj'),
        failing.warned,
      ],
      [
        '/home/u/proj',
        [`${AUTHORITY}/workspaces/proj`],
        undefined,
        [
          `the canonical URI of ${AUTHORITY}/workspaces/proj could not be mapped: Error: boom`,
        ],
      ],
    );
  });

  it('F-0410 AC-1: a failed connect shows the dialog with Edit for the folder of the window’s authority', async () => {
    const seen = await registered({failure: containerSetupFailed()});
    await seen.recording
      .registered()
      ?.resolve(FOLDER_AUTHORITY, {resolveAttempt: 1})
      .catch(() => undefined);
    deepStrictEqual(seen.shown, [
      ['Retry', 'Edit devcontainer.json Locally', 'More Actions...'],
    ]);
  });

  it('F-0202 AC-27, F-0410 AC-20: a failed connect of a folder reached through an SSH host shows Edit in SSH in Edit Locally’s place, and one reached through another outer hop does not', async () => {
    function nested(outer: DecodedTarget): string {
      return encodeAuthority({
        family: 'dev-container',
        target: {payload: FOLDER_PAYLOAD, outer},
        rawHostString: FOLDER_PAYLOAD,
      });
    }
    const shown: string[][] = [];
    for (const outer of [
      {
        family: 'ssh-remote',
        target: {kind: 'plain', text: 'devbox'},
        rawHostString: 'devbox',
      },
      {
        family: 'tunnel',
        target: {tunnelName: 'box'},
        rawHostString: 'box',
      },
    ] as const satisfies readonly DecodedTarget[]) {
      const seen = await registered({failure: containerSetupFailed()});
      await seen.recording
        .registered()
        ?.resolve(nested(outer), {resolveAttempt: 1})
        .catch(() => undefined);
      shown.push(...seen.shown);
    }
    deepStrictEqual(shown, [
      ['Retry', 'Edit devcontainer.json in SSH', 'More Actions...'],
      ['Retry', 'Edit devcontainer.json Locally', 'More Actions...'],
    ]);
  });

  it('F-0410 AC-23 (c6024-wsl-window-folder): a failed connect of a folder opened from a window already connected to a distro, which has no outer hop, shows Edit in WSL', async () => {
    const payload = devContainerPayloadOf({
      kind: 'folder',
      hostPath: '/w',
      localDocker: false,
      configFile: {
        $mid: 1,
        path: '/w/.devcontainer/devcontainer.json',
        scheme: 'vscode-remote',
        external:
          'vscode-remote://wsl%2Bubuntu-24.04/w/.devcontainer/devcontainer.json',
      },
    });
    const seen = await registered({failure: containerSetupFailed()});
    await seen.recording
      .registered()
      ?.resolve(
        encodeAuthority({
          family: 'dev-container',
          target: {payload},
          rawHostString: payload,
        }),
        {resolveAttempt: 1},
      )
      .catch(() => undefined);
    deepStrictEqual(seen.shown, [
      ['Retry', 'Edit devcontainer.json in WSL', 'More Actions...'],
    ]);
  });

  it('F-0410: a failed connect of an authority that names no folder shows the dialog without Edit', async () => {
    const seen = await registered({failure: containerSetupFailed()});
    await seen.recording
      .registered()
      ?.resolve(AUTHORITY, {resolveAttempt: 1})
      .catch(() => undefined);
    deepStrictEqual(seen.shown, [['Retry', 'More Actions...']]);
  });

  it('F-0410 5.0 step 4, F-0409 BR-9 (card #4397): a window whose dialog is left by More Actions... with no name known registers no label, so the manifest’s formatter titles it Dev Container and the editor keeps none for the next window', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'More Actions...'},
    });
    await settledResolve(seen, 1);
    deepStrictEqual([seen.formatters, seen.disposed], [[], []]);
  });

  it('F-0409 BR-9, F-0501 BR-2a (card #4397): a nameless failed attempt that carries a Docker context registers the plain suffix with the context', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      attemptIdentity: {name: undefined, context: 'remote'},
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(suffixesOf(seen), ['Dev Container @ remote']);
  });

  it('F-0409 BR-9 (card #4397): a known folder whose known identity has an empty name and no context registers no label', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      known: {
        'remote-oss.remote-containers.connectedNames': {
          '/w#/w/.devcontainer/devcontainer.json': {
            name: '',
            context: undefined,
          },
        },
      },
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(seen.formatters, []);
  });

  it('F-0409 BR-9: a folder this profile connected before keeps its name when the connect fails, and one it never connected is bare', async () => {
    const known = KNOWN_PROJ;
    const knownFolder = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      known,
    });
    await settledResolve(knownFolder, 1, FOLDER_AUTHORITY);
    const otherFolder = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
    });
    await settledResolve(otherFolder, 1, FOLDER_AUTHORITY);
    deepStrictEqual(
      [suffixesOf(knownFolder), suffixesOf(otherFolder)],
      [['Dev Container: Proj'], []],
    );
  });

  it('F-0503 AC-15: the name the failed attempt read names the disconnected label, and a read that gives none falls back to the known name', async () => {
    const known = KNOWN_PROJ;
    async function settled(options?: Parameters<typeof registered>[0]) {
      const seen = await registered({
        failure: containerSetupFailed(),
        dialog: 'escape',
        ...options,
      });
      await settledResolve(seen, 1, FOLDER_AUTHORITY);
      return seen;
    }
    deepStrictEqual(
      [
        suffixesOf(
          await settled({
            attemptIdentity: {name: 'Old Glibc', context: undefined},
          }),
        ),
        suffixesOf(await settled({known})),
      ],
      [['Dev Container: Old Glibc'], ['Dev Container: Proj']],
    );
  });

  /** The disconnected label's suffixes of a window whose connect failed with `options`. */
  async function disconnectedSuffixes(
    options: Parameters<typeof registered>[0],
  ) {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      ...options,
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    return suffixesOf(seen);
  }

  it('F-0202 AC-63 (c5633-ssh-down): a known name with a routed SSH host gives the disconnected label the host after the name', async () => {
    deepStrictEqual(
      await disconnectedSuffixes({
        known: KNOWN_PROJ,
        routedAlias: 'engine-host',
      }),
      ['Dev Container: Proj @ engine-host'],
    );
  });

  it('F-0202 AC-63 (c5633-ssh-down): a known name with no routed host keeps the disconnected label as it was', async () => {
    deepStrictEqual(await disconnectedSuffixes({known: KNOWN_PROJ}), [
      'Dev Container: Proj',
    ]);
  });

  it('F-0202 AC-63 (c5633-ssh-down): the identity the failed attempt read is not changed by the routed host', async () => {
    deepStrictEqual(
      await disconnectedSuffixes({
        known: KNOWN_PROJ,
        routedAlias: 'engine-host',
        attemptIdentity: {name: 'Old Glibc', context: undefined},
      }),
      ['Dev Container: Old Glibc'],
    );
  });

  it('F-0409 BR-9: a connect that settles connected records the folder’s identity, and a state that cannot be written is only logged', async () => {
    const recorded = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(recorded, 1, FOLDER_AUTHORITY);
    const readOnly = await registered({
      identity: {name: 'Proj', context: undefined},
      updateRejection: new Error('the state is read-only'),
    });
    await settledResolve(readOnly, 1, FOLDER_AUTHORITY);
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(
      [
        recorded.memento['remote-oss.remote-containers.connectedNames'],
        readOnly.warned,
      ],
      [
        {
          '/w#/w/.devcontainer/devcontainer.json': {
            name: 'Proj',
            context: undefined,
          },
        },
        [
          'the name of the connection could not be kept: the state is read-only',
        ],
      ],
    );
  });

  it('F-0409 BR-9: a state that rejects with a text is logged by that text', async () => {
    const seen = await registered({
      identity: {name: 'Proj', context: undefined},
      updateRejection: 'read-only state',
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(seen.warned, [
      'the name of the connection could not be kept: read-only state',
    ]);
  });

  it('F-0409 BR-9: a connection with no identity yet records the unnamed one', async () => {
    const seen = await registered();
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(
      seen.memento['remote-oss.remote-containers.connectedNames'],
      {
        '/w#/w/.devcontainer/devcontainer.json': {
          name: undefined,
          context: undefined,
        },
      },
    );
  });

  it('F-0410 5.0 step 4: Escape on the dialog is More Actions..., and registers the label too', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
      known: KNOWN_PROJ,
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(suffixesOf(seen), ['Dev Container: Proj']);
  });

  it('F-0410 5.0 steps 2 and 4, AC-1: while the dialog is open there is no label, and it comes when the user leaves the dialog', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'open',
      known: KNOWN_PROJ,
    });
    const running = settledResolve(seen, 1, FOLDER_AUTHORITY);
    await new Promise(resolve => setImmediate(resolve));
    const whileOpen = suffixesOf(seen);
    seen.closeDialog('More Actions...');
    await running;
    deepStrictEqual(
      [whileOpen, suffixesOf(seen)],
      [[], ['Dev Container: Proj']],
    );
  });

  it('F-0410 5.0 step 4: Retry reloads the window, so no label is registered', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'Retry'},
    });
    await settledResolve(seen, 1);
    deepStrictEqual(seen.formatters, []);
  });

  it('F-0409 AC-22, ruling 12: Retry stores the paused retry for the container the connector says its last connect found', async () => {
    const seen = await registered({
      failure: containerUnusable('paused'),
      failedContainer: {containerId: 'e'.repeat(64), paused: true},
      dialog: {button: 'Retry'},
    });
    await settledResolve(seen, 1);
    deepStrictEqual(seen.stored, ['e'.repeat(64)]);
  });

  it('F-0410 5.0 step 4: Edit Locally leaves the authority, so no label is registered', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'open',
    });
    const running = settledResolve(seen, 1, FOLDER_AUTHORITY);
    await new Promise(resolve => setImmediate(resolve));
    seen.closeDialog('Edit devcontainer.json Locally');
    await running;
    deepStrictEqual(seen.formatters, []);
  });

  it('F-0410 5.0 step 4: a failed settle that shows no dialog registers the label at once', async () => {
    const seen = await registered({
      failure: {...containerSetupFailed(), silent: true},
      dialog: 'open',
      known: KNOWN_PROJ,
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(suffixesOf(seen), ['Dev Container: Proj']);
  });

  it('F-0410 5.0 step 4: a later failure leaves the label that is there, and a later connect replaces it with the named one', async () => {
    const seen = await registered({
      answers: [containerSetupFailed(), containerSetupFailed(), CONNECTED],
      dialog: {button: 'More Actions...'},
      known: KNOWN_PROJ,
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    await settledResolve(seen, 2, FOLDER_AUTHORITY);
    const afterFailures = seen.formatters.length;
    seen.identify({name: 'Renamed', context: undefined});
    await settledResolve(seen, 3, FOLDER_AUTHORITY);
    deepStrictEqual(
      [afterFailures, suffixesOf(seen), seen.disposed],
      [1, ['Dev Container: Proj', 'Dev Container: Renamed'], ['label']],
    );
  });

  it('F-0504 AC-1: a connected first resolve registers the named label only', async () => {
    const seen = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(seen, 1);
    deepStrictEqual(
      [suffixesOf(seen), seen.disposed],
      [['Dev Container: Proj'], []],
    );
  });

  it('F-0410 5.0 step 4: a label that comes after dispose is not registered, for a failure either', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: {button: 'More Actions...'},
    });
    const running = settledResolve(seen, 1);
    seen.result.dispose();
    await running;
    deepStrictEqual(seen.formatters, []);
  });

  it('F-0501 AC-1: the first connected resolve of a folder window stores its Open Recent entry with the tilded host path and the static suffix, once', async () => {
    const seen = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    await settledResolve(seen, 2, FOLDER_AUTHORITY);
    deepStrictEqual(seen.recentAdded, ['/w [Dev Container]']);
  });

  it('F-0109 AC-31 (card #5718): a connect whose open asked for no entry stores none, asks for the hand-off once and by the authority’s own text, and a connect that is asked nothing stores its entry', async () => {
    const asked = await registered({
      identity: {name: 'Proj', context: undefined},
      noRecentEntry: true,
    });
    await settledResolve(asked, 1, FOLDER_AUTHORITY);
    await settledResolve(asked, 2, FOLDER_AUTHORITY);
    const plain = await registered({
      identity: {name: 'Proj', context: undefined},
    });
    await settledResolve(plain, 1, FOLDER_AUTHORITY);
    deepStrictEqual(
      [asked.recentAdded, asked.handoffAsked.length, plain.recentAdded],
      [[], 1, ['/w [Dev Container]']],
    );
  });

  /** The authority of a volume window that clones into the named volume `data` the folder `repo`; `recovery` makes it the recovery container. */
  function cloneAuthorityOf(recovery?: true): string {
    const payload = volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://example.test/repo.git',
      volumeName: 'data',
      folder: 'repo',
      inspectVolume: false,
      ...(recovery === undefined ? {} : {recovery}),
    });
    return encodeAuthority({
      family: 'dev-container',
      target: {payload},
      rawHostString: payload,
    });
  }

  it('F-0504 AC-9, AC-10, AC-11, AC-12, AC-13 (card #5810): a volume window stores its Open Recent entry once, labelled by what its connect found of the volume', async () => {
    const cases: Array<{authority: string; facts: VolumeFacts}> = [
      {authority: cloneAuthorityOf(), facts: {kind: 'clone', created: true}},
      {authority: cloneAuthorityOf(), facts: {kind: 'clone', created: false}},
      {
        authority: volumeAuthorityOf(true),
        facts: {kind: 'explore', empty: false},
      },
      {
        authority: volumeAuthorityOf(true),
        facts: {kind: 'explore', empty: true},
      },
    ];
    const [created, existing, filled, empty] = await Promise.all(
      cases.map(async ({authority, facts}) => {
        const seen = await registered({volumeFacts: facts});
        await settledResolve(seen, 1, authority);
        await settledResolve(seen, 2, authority);
        return seen.recentAdded;
      }),
    );
    deepStrictEqual(
      [created, existing, filled, empty],
      [
        ['repo in data [Dev Container]'],
        ['repo [Dev Container]'],
        ['Volume data [Dev Container]'],
        ['volume [Dev Container]'],
      ],
    );
  });

  it('F-0504 AC-9 (card #5810): a volume window stores no entry when the connect found nothing of the volume, when the open asked for none, or when it is the recovery container', async () => {
    const [unknown, asked, recovery] = await Promise.all([
      registered(),
      registered({
        noRecentEntry: true,
        volumeFacts: {kind: 'clone', created: true},
      }),
      registered({volumeFacts: {kind: 'clone', created: true}}),
    ]);
    await settledResolve(unknown, 1, cloneAuthorityOf());
    await settledResolve(asked, 1, cloneAuthorityOf());
    await settledResolve(recovery, 1, cloneAuthorityOf(true));
    deepStrictEqual(
      [unknown.recentAdded, asked.recentAdded, recovery.recentAdded],
      [[], [], []],
    );
  });

  it('F-0501 AC-1: an authority that names no folder stores no Open Recent entry', async () => {
    const seen = await registered();
    await settledResolve(seen, 1);
    deepStrictEqual(seen.recentAdded, []);
  });

  it('F-0501 AC-1: a connect that fails stores no Open Recent entry', async () => {
    const seen = await registered({
      failure: containerSetupFailed(),
      dialog: 'escape',
    });
    await settledResolve(seen, 1, FOLDER_AUTHORITY);
    deepStrictEqual(seen.recentAdded, []);
  });
});
