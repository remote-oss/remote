import {deepStrictEqual} from 'node:assert';
import {
  type ConnectPhase,
  type Connected,
  type DecodedTarget,
  encodeAuthority,
  type Failed,
  type ResourceLabelFormatter,
} from 'lib-authority';
import {recordingResolverEditor} from 'lib-authority/testing/recording-resolver-editor';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  applePayloadOf,
  applePickKeyOf,
} from '../../src/attach/apple-payload.ts';
import {k8sPayloadOf} from '../../src/attach/k8s-payload.ts';
import {k8sPickKeyOf} from '../../src/attach/k8s-pick-record.ts';
import {attachedPayloadOf} from '../../src/attach/payload.ts';
import {attachPickKeyOf} from '../../src/attach/pick-record.ts';
import type {ContainerConnector} from '../../src/connect/connector.ts';
import {
  attachedNotFound,
  attachedNotRunning,
  attachFailed,
} from '../../src/connect/failures.ts';
import {
  type AttachedFamily,
  appleContainerFamilyOf,
  attachedContainerFamilyOf,
  type ConnectorRegistrationHost,
  k8sContainerFamilyOf,
  registerAttachedResolver,
} from '../../src/connect/register-connector.ts';
import type {DeclaredPorts} from '../../src/ports/declared-forwards.ts';
import {CONTAINERS_DOCUMENTATION} from '../../src/surfaces/recovery-presenter.ts';
import {inertRecoveryPorts} from './inert-recovery-ports.ts';

const TARGET = {containerName: '/web', context: 'remote'};
const PAYLOAD = attachedPayloadOf(TARGET);
const PICK_KEY = attachPickKeyOf(TARGET);
const POD_TARGET = {
  context: 'kind-lab',
  podname: 'web-1',
  namespace: 'default',
  name: 'app',
  image: 'nginx',
};
const POD_PAYLOAD = k8sPayloadOf(POD_TARGET);
const POD_KEY = k8sPickKeyOf(POD_TARGET);
const APPLE_TARGET = {name: 'web', image: 'nginx'};
const APPLE_PAYLOAD = applePayloadOf(APPLE_TARGET);
const APPLE_KEY = applePickKeyOf(APPLE_TARGET);

/** The ports a connection holds in the forwarding rows: what its merged configuration declares. */
const HELD_PORTS: DeclaredPorts = {
  forwardPorts: [8123],
  portsAttributes: undefined,
  otherPortsAttributes: undefined,
};

const CONNECTED: Connected = {
  address: {host: '127.0.0.1', port: 4321},
  connectionToken: 'token',
  extensionHostEnv: {},
  environmentTunnels: [],
  trusted: true,
};

/** A family that names its targets by their payload and labels a disconnected window `Pod <payload>`. */
const POD_FAMILY: AttachedFamily = {
  family: 'k8s-container',
  forwardsDeclaredPorts: false,
  pickKeyOf: payload => (payload === 'none' ? undefined : `pod ${payload}`),
  labelSuffixOf: decoded =>
    decoded !== undefined &&
    'payload' in decoded.target &&
    decoded.target.payload !== 'none'
      ? `Pod ${decoded.target.payload}`
      : undefined,
};

/** A connector whose every member does nothing and answers nothing, for a row to put its own members on. */
function quietConnector(): Record<string, () => unknown> {
  const members: Record<string, () => unknown> = {};
  for (const name of [
    'cancel',
    'revealDetails',
    'announceShutdown',
    'heldConnection',
    'failedContainer',
    'heldIdentity',
    'attemptIdentity',
    'heldPorts',
  ]) {
    members[name] = () => undefined;
  }
  for (const name of [
    'onHeldChanged',
    'onTransportLost',
    'onTransportClosed',
  ]) {
    members[name] = () => () => undefined;
  }
  for (const name of [
    'leaveShutdown',
    'canonicalPathOf',
    'clearRequireLocalPort',
    'restoreRequireLocalPort',
  ]) {
    members[name] = () => Promise.resolve(undefined);
  }
  return members;
}

/** A registration of the attached families over fakes; `family` and the picks are the test's. */
async function registeredWith(
  options: {
    picks?: string[];
    confirm?: boolean;
    answer?: Connected | Failed;
    button?: string;
    /** What the quick picks of More Actions... answer in turn. */
    pickAnswers?: string[];
    family?: (connector: ContainerConnector) => AttachedFamily;
    container?: {image: string; name: string};
    /** The SSH host the connect went through. */
    host?: string;
    /** The window's own authority, which a nested resolve takes its outer hop from. */
    windowAuthority?: string;
    /** Runs while the connect is under way, before it answers. */
    duringConnect?: () => void;
  } = {},
) {
  const events: string[] = [];
  const picks = new Set(options.picks ?? []);
  const pickAnswers = [...(options.pickAnswers ?? [])];
  const formatters: ResourceLabelFormatter[] = [];
  const held = new Set<ResourceLabelFormatter>();
  const connects: string[] = [];
  const recording = recordingResolverEditor(events, {
    windowId: 'window-1',
    ...(options.windowAuthority === undefined
      ? {}
      : {authority: options.windowAuthority}),
  });
  const listeners: Array<(phase: ConnectPhase) => void> = [];
  const connector = Object.assign(quietConnector(), {
    connect: () => {
      for (const listener of listeners) {
        listener({name: 'installing'});
      }
      connects.push('connect');
      options.duringConnect?.();
      recording.fireTimers();
      return Promise.resolve(options.answer ?? CONNECTED);
    },
    heldPorts: () => HELD_PORTS,
    attachedContainer: () =>
      options.container === undefined
        ? undefined
        : {...options.container, id: 'a'.repeat(64)},
    routedAlias: () => options.host,
    startAttachedContainer: () => {
      events.push('startContainer');
      return Promise.resolve(false);
    },
    onPhase: (listener: (phase: ConnectPhase) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
  }) as unknown as ContainerConnector;
  const host = {
    resolverEditor: recording.editor,
    labels: {
      registerResourceLabelFormatter: (formatter: ResourceLabelFormatter) => {
        formatters.push(formatter);
        held.add(formatter);
        return {
          dispose: () => {
            held.delete(formatter);
          },
        };
      },
    },
    presenter: inertRecoveryPorts({
      showError: () => Promise.resolve(options.button),
      pick: () => Promise.resolve(pickAnswers.shift()),
      later: task => {
        task();
      },
      closeRemote: () => {
        events.push('closeRemote');
        return Promise.resolve();
      },
      reloadWindow: () => {
        events.push('reload');
        return Promise.resolve();
      },
      openRecent: () => {
        events.push('openRecent');
        return Promise.resolve();
      },
      openExternal: address => {
        events.push(`open ${address}`);
        return Promise.resolve();
      },
    }),
    translate: (template: string) => template,
    portsView: {
      enablePortsView: () => {
        portsViewCalls += 1;
        return Promise.resolve();
      },
    },
    forwarder: {
      forward: (declared: DeclaredPorts | undefined) => {
        forwarded.push(declared);
        return Promise.resolve();
      },
    },
  } as unknown as ConnectorRegistrationHost;
  const questions: string[] = [];
  const forwarded: Array<DeclaredPorts | undefined> = [];
  let portsViewCalls = 0;
  const result = await registerAttachedResolver(
    host,
    connector,
    {
      resolversGranted: true,
      logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
    },
    {
      chooseContainer: () => {
        events.push('chooseContainer');
        return Promise.resolve();
      },
      picked: key => picks.has(key),
      record: key => {
        picks.add(key);
        events.push(`record ${key}`);
        return Promise.resolve();
      },
      confirm: () => {
        questions.push('warning');
        return Promise.resolve(options.confirm ?? true);
      },
    },
    options.family?.(connector) ?? attachedContainerFamilyOf(connector, t => t),
  );
  /** Resolves the authority as the editor does; a refusal or a failure is the resolver's error, which the rows don't read. */
  async function resolve(authority: string, resolveAttempt: number) {
    try {
      await recording.registered()?.resolve(authority, {
        resolveAttempt,
        ...(options.windowAuthority === undefined ? {} : {execServer: {}}),
      });
    } catch {
      events.push('refused');
    }
  }
  return {
    result,
    events,
    connects,
    questions,
    formatters,
    /** The labels registered and not disposed. */
    held: () => [...held],
    picks,
    recording,
    resolve,
    portsViewCalls: () => portsViewCalls,
    forwarded,
    /** Lets the quick pick that a dialog queued run to its end. */
    settle: () => new Promise(resolve => setImmediate(resolve)),
    dispose: () => {
      result.dispose();
    },
  };
}

function authorityOf(
  family: AttachedFamily['family'],
  payload: string,
): string {
  return encodeAuthority({
    family,
    target: {payload},
    rawHostString: payload,
  });
}

/** Resolves the authority twice and gives the questions asked, the connects made and the picks recorded. */
async function resolvedTwice(
  seen: Awaited<ReturnType<typeof registeredWith>>,
  authority: string,
): Promise<[string[], string[], string[]]> {
  await seen.resolve(authority, 1);
  await seen.resolve(authority, 2);
  return [seen.questions, seen.connects, [...seen.picks]];
}

describe('the registration of the attached families (card containers-163, ruling-2186-attach-gate)', () => {
  it('F-0601 AC-1 (c163-gate-unpicked): a target the user never picked shows the warning first, and nothing connects before the answer', async () => {
    const seen = await registeredWith({confirm: false});
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      [seen.questions, seen.connects, seen.picks.size],
      [['warning'], [], 0],
    );
  });

  it('F-0601 AC-1 (c163-gate-confirm): confirming connects and records the target, and a second resolve asks nothing', async () => {
    const seen = await registeredWith({confirm: true});
    deepStrictEqual(
      await resolvedTwice(seen, authorityOf('attached-container', PAYLOAD)),
      [['warning'], ['connect', 'connect'], [PICK_KEY]],
    );
  });

  it('F-1102 duty 2 (c3829-ports-view): an attached window sets forwardedPortsViewEnabled once its first resolve settles connected, as the container window does, and a resolve that fails sets none', async () => {
    const connected = await registeredWith({picks: [PICK_KEY]});
    await connected.resolve(authorityOf('attached-container', PAYLOAD), 1);
    const failed = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
    });
    await failed.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      [connected.portsViewCalls(), failed.portsViewCalls()],
      [1, 0],
    );
  });

  it('F-0602 AC-34 (card #4451): an attached window hands its held ports to the forwarder after every resolve that settles connected', async () => {
    const seen = await registeredWith({picks: [PICK_KEY]});
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 2);
    deepStrictEqual(seen.forwarded, [HELD_PORTS, HELD_PORTS]);
  });

  it('F-0602 AC-34 (card #4451): an attached resolve that fails forwards nothing, and nothing is forwarded after the registration is disposed', async () => {
    const failed = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
    });
    await failed.resolve(authorityOf('attached-container', PAYLOAD), 1);
    const disposed = await registeredWith({picks: [PICK_KEY]});
    disposed.dispose();
    await disposed.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual([failed.forwarded, disposed.forwarded], [[], []]);
  });

  it('F-0604, F-0605 (card #4451): a Kubernetes window and an Apple container window forward nothing when they connect, having no attach file to declare ports', async () => {
    const podWindow = await registeredWith({
      picks: [POD_KEY],
      family: () => k8sContainerFamilyOf(template => template),
    });
    await podWindow.resolve(authorityOf('k8s-container', POD_PAYLOAD), 1);
    const apple = await registeredWith({
      picks: [APPLE_KEY],
      family: () => appleContainerFamilyOf(),
    });
    await apple.resolve(authorityOf('apple-container', APPLE_PAYLOAD), 1);
    deepStrictEqual(
      [
        podWindow.connects,
        podWindow.forwarded,
        apple.connects,
        apple.forwarded,
      ],
      [['connect'], [], ['connect'], []],
    );
  });

  it('F-0601 AC-1 (c163-gate-picked): a target the command recorded connects with no question', async () => {
    const seen = await registeredWith({picks: [PICK_KEY]});
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual([seen.questions, seen.connects], [[], ['connect']]);
  });

  it('F-0601 AC-1 (c163-gate-key): the pick is the container’s name and its engine, whatever the working folder, and a payload of another shape is malformed here: refused with no question, and the connector is never reached', async () => {
    const walked = attachedPayloadOf({...TARGET, cwd: '//wsl$/distro'});
    const seen = await registeredWith({picks: [PICK_KEY]});
    await seen.resolve(authorityOf('attached-container', walked), 1);
    await seen.resolve(authorityOf('attached-container', 'zz'), 2);
    deepStrictEqual([seen.questions, seen.connects], [[], ['connect']]);
  });

  it('F-0604 AC-1 (c163-family): another family registers its own authority, names its picks and labels its disconnected window by its own rules', async () => {
    const seen = await registeredWith({
      family: () => POD_FAMILY,
      answer: attachFailed(),
      button: 'More Actions...',
    });
    await seen.resolve(authorityOf('k8s-container', 'abc'), 1);
    await seen.resolve(authorityOf('k8s-container', 'abc'), 2);
    await seen.resolve(authorityOf('k8s-container', 'none'), 3);
    deepStrictEqual(
      [
        seen.events.filter(line => line.startsWith('register ')),
        seen.questions,
        [...seen.picks],
        seen.formatters.length > 0,
      ],
      [['register k8s-container'], ['warning'], ['pod abc'], true],
    );
  });

  it('F-0601 AC-33 (c163-disconnected-label): a failure that leaves an attached window disconnected labels it with the container the attempt found, and with nothing when the payload names none', async () => {
    const found = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
      button: 'More Actions...',
      container: {image: 'nginx:1', name: 'web'},
    });
    await found.resolve(authorityOf('attached-container', PAYLOAD), 1);
    const absent = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
      button: 'More Actions...',
    });
    await absent.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      [
        found.formatters.map(each => JSON.stringify(each).includes('nginx:1')),
        absent.formatters.length,
      ],
      [[true], 1],
    );
  });

  it('F-0601 AC-25 (c0601-ssh-label): a window attached through an SSH host labels its container with that host, and one that went through none labels it with no host', async () => {
    const through = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
      button: 'More Actions...',
      container: {image: 'nginx:1', name: 'web'},
      host: 'engine-host',
    });
    await through.resolve(authorityOf('attached-container', PAYLOAD), 1);
    const local = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
      button: 'More Actions...',
      container: {image: 'nginx:1', name: 'web'},
    });
    await local.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      [through.formatters, local.formatters].map(formatters =>
        formatters.map(each =>
          JSON.stringify(each).includes(
            'Container nginx:1 (web) @ engine-host',
          ),
        ),
      ),
      [[true], [false]],
    );
  });

  it('F-0601 AC-25 (c0601-ssh-label-authority): a window whose resolve nests in an SSH window labels the authority the window has, with its host, and not the one the editor handed over without it', async () => {
    const seen = await registeredWith({
      picks: [PICK_KEY],
      container: {image: 'nginx:1', name: 'web'},
      host: 'engine-host',
      windowAuthority: `${authorityOf('attached-container', PAYLOAD)}@ssh-remote+engine-host`,
    });
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      seen.held().map(each => each.authority),
      [`${authorityOf('attached-container', PAYLOAD)}@ssh-remote+engine-host`],
    );
  });

  it('F-0601 AC-32, AC-33, AC-35 (c163-presenter): the shared presenter acts through the host: Start Container, Choose Container, Close Remote, and the quick pick of More Actions... with Reload Window, Open Recent and Open Documentation', async () => {
    const calls: string[] = [];
    const cases: Array<[Failed, string, string[]]> = [
      [attachedNotRunning('nginx:1', 'web', ''), 'Start Container', []],
      [attachedNotFound('/web'), 'Choose Container', []],
      [attachFailed(), 'Close Remote', []],
      [attachFailed(), 'More Actions...', ['Reload Window']],
      [attachFailed(), 'More Actions...', ['Open Recent...']],
      [
        attachFailed(),
        'More Actions...',
        ['Open Documentation', 'Open Documentation'],
      ],
    ];
    for (const [answer, button, pickAnswers] of cases) {
      const seen = await registeredWith({
        picks: [PICK_KEY],
        answer,
        button,
        pickAnswers,
      });
      const resolving = seen.resolve(
        authorityOf('attached-container', PAYLOAD),
        1,
      );
      // Close Remote leaves the resolve pending, as the window is on its way out.
      if (button !== 'Close Remote') {
        await resolving;
      }
      await seen.settle();
      seen.dispose();
      calls.push(
        seen.events
          .filter(
            line =>
              !/^(register|unregister|progress|phase|timer|notAvailable|temporarilyNotAvailable|refused)/.test(
                line,
              ),
          )
          .join(', '),
      );
    }
    deepStrictEqual(calls, [
      'startContainer, reload',
      'chooseContainer',
      'closeRemote',
      'reload',
      'openRecent',
      `open ${CONTAINERS_DOCUMENTATION}, open ${CONTAINERS_DOCUMENTATION}`,
    ]);
  });

  it('F-0601 AC-1 (c163-family-container): the attached container family names no pick for a payload that is no target, and no label for a target that is no payload', () => {
    const family = attachedContainerFamilyOf(
      {
        attachedContainer: () => undefined,
        routedAlias: () => undefined,
      } as unknown as ContainerConnector,
      template => template,
    );
    deepStrictEqual(
      [
        family.pickKeyOf('zz'),
        family.pickKeyOf(PAYLOAD),
        family.labelSuffixOf({
          family: 'attached-container',
          target: {},
          rawHostString: 'x',
        } as unknown as DecodedTarget),
        family.labelSuffixOf({
          family: 'attached-container',
          target: {payload: 'zz'},
          rawHostString: 'zz',
        }),
        family.labelSuffixOf(undefined),
      ],
      [undefined, PICK_KEY, undefined, undefined, undefined],
    );
  });

  it('F-0604 AC-35 (c191-pod-gate-unpicked): a pod the user never picked shows the warning first, and nothing connects when it is declined', async () => {
    const seen = await registeredWith({
      confirm: false,
      family: () => k8sContainerFamilyOf(t => t),
    });
    await seen.resolve(authorityOf('k8s-container', POD_PAYLOAD), 1);
    deepStrictEqual(
      [seen.questions, seen.connects, seen.picks.size],
      [['warning'], [], 0],
    );
  });

  it('F-0604 AC-35 (c191-pod-gate-confirm): confirming connects and records the pod by context, namespace, pod and container, and a second resolve asks nothing', async () => {
    const seen = await registeredWith({
      family: () => k8sContainerFamilyOf(t => t),
    });
    deepStrictEqual(
      await resolvedTwice(seen, authorityOf('k8s-container', POD_PAYLOAD)),
      [['warning'], ['connect', 'connect'], [POD_KEY]],
    );
  });

  it('F-0604 AC-35 (c191-pod-gate-picked): a pod the command recorded connects with no question', async () => {
    const seen = await registeredWith({
      picks: [POD_KEY],
      family: () => k8sContainerFamilyOf(t => t),
    });
    await seen.resolve(authorityOf('k8s-container', POD_PAYLOAD), 1);
    deepStrictEqual([seen.questions, seen.connects], [[], ['connect']]);
  });

  it('F-0604 AC-35 (c191-pod-shapes): the pod authority decodes only a pod payload: an attached payload, a pod with a bad member and a payload that is no hex are refused with no question and the connector is never reached', async () => {
    const seen = await registeredWith({
      family: () => k8sContainerFamilyOf(t => t),
    });
    await seen.resolve(authorityOf('k8s-container', PAYLOAD), 1);
    await seen.resolve(
      authorityOf(
        'k8s-container',
        k8sPayloadOf({...POD_TARGET, namespace: '-x'}),
      ),
      2,
    );
    await seen.resolve(authorityOf('k8s-container', 'zz'), 3);
    deepStrictEqual([seen.questions, seen.connects], [[], []]);
  });

  it('F-0604 AC-35 (c191-pod-on-attached): a pod payload on the attached authority is malformed: refused with no question, and the connector is never reached', async () => {
    const seen = await registeredWith({});
    await seen.resolve(authorityOf('attached-container', POD_PAYLOAD), 1);
    deepStrictEqual([seen.questions, seen.connects], [[], []]);
  });

  it('F-0604 AC-35 (c191-pod-family): the pod family names a pick for a pod and none for another payload, and labels a disconnected window with the container, the pod and the image', () => {
    const family = k8sContainerFamilyOf(template => template);
    deepStrictEqual(
      [
        family.pickKeyOf(POD_PAYLOAD),
        family.pickKeyOf('zz'),
        family.labelSuffixOf({
          family: 'k8s-container',
          target: {payload: POD_PAYLOAD},
          rawHostString: POD_PAYLOAD,
        }),
        family.labelSuffixOf({
          family: 'k8s-container',
          target: {payload: 'zz'},
          rawHostString: 'zz',
        }),
        family.labelSuffixOf({
          family: 'k8s-container',
          target: {},
          rawHostString: 'x',
        } as unknown as DecodedTarget),
        family.labelSuffixOf(undefined),
      ],
      [
        POD_KEY,
        undefined,
        'app in web-1 (nginx)',
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});

/** The suffixes of the labels `seen` holds now. */
function heldSuffixes(
  seen: Awaited<ReturnType<typeof registeredWith>>,
): Array<string | undefined> {
  return seen.held().map(each => each.formatting.workspaceSuffix);
}

describe('the attached window labels itself once connected (card #4241)', () => {
  it('F-0602 AC-3 (c4241-connected-label): a resolve that settles connected labels the window with the container the attempt found, and a second one replaces it, so one label is held', async () => {
    const seen = await registeredWith({
      picks: [PICK_KEY],
      container: {image: 'nginx:1', name: 'web'},
    });
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 2);
    deepStrictEqual(
      [seen.formatters.length, heldSuffixes(seen)],
      [2, ['Container nginx:1 (web) @ remote']],
    );
  });

  it('F-0602 AC-3, F-0601 AC-33 (c4241-failed-once): a resolve that fails registers the disconnected window’s label alone, once', async () => {
    const seen = await registeredWith({
      picks: [PICK_KEY],
      answer: attachFailed(),
      container: {image: 'nginx:1', name: 'web'},
    });
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(
      [seen.formatters.length, heldSuffixes(seen)],
      [1, ['Container nginx:1 (web) @ remote']],
    );
  });

  it('F-0602 AC-3 (c4241-disposed-unlabelled): a registration disposed while its resolve runs registers no label when it settles connected', async () => {
    const holder: {dispose(): void} = {dispose: () => undefined};
    const seen = await registeredWith({
      picks: [PICK_KEY],
      container: {image: 'nginx:1', name: 'web'},
      duringConnect: () => {
        holder.dispose();
      },
    });
    holder.dispose = seen.dispose;
    await seen.resolve(authorityOf('attached-container', PAYLOAD), 1);
    deepStrictEqual(seen.formatters.length, 0);
  });

  it('F-0604 AC-35, F-0605 AC-14 (c4241-family-labels): a pod’s window and an Apple container’s window are labelled by their own family once connected, the Apple one with no Apple Container suffix', async () => {
    const appleTarget = {name: 'web', image: 'nginx:1'};
    const podWindow = await registeredWith({
      picks: [POD_KEY],
      family: () => k8sContainerFamilyOf(template => template),
    });
    await podWindow.resolve(authorityOf('k8s-container', POD_PAYLOAD), 1);
    const appleWindow = await registeredWith({
      picks: [applePickKeyOf(appleTarget)],
      family: () => appleContainerFamilyOf(),
    });
    await appleWindow.resolve(
      authorityOf('apple-container', applePayloadOf(appleTarget)),
      1,
    );
    deepStrictEqual(
      [heldSuffixes(podWindow), heldSuffixes(appleWindow)],
      [['app in web-1 (nginx)'], ['web (nginx:1)']],
    );
  });
});
