import {deepStrictEqual} from 'node:assert';
import type {
  ConnectInput,
  ConnectPhase,
  Connected,
  DecodedTarget,
  Failed,
} from 'lib-authority';
import type {DistroRow, DistrosResult} from 'lib-wsl';
import {
  type ConnectEnginePorts,
  connectWsl,
  engineFailure,
  type HeldSession,
  NOT_WINDOWS_LINE,
  phaseOf,
  type ProxyReady,
} from '../../src/connect/connect-engine.ts';

/** A registered distro row. */
function distroRow(name: string, isDefault = false): DistroRow {
  return {name, isDefault, state: 'stopped', version: 2};
}

/** The input of a first resolve of `wsl+<distro>`. */
function inputFor(distro: string, outer?: DecodedTarget): ConnectInput {
  return {
    target: outer === undefined ? {distro} : {distro, outer},
    rawHostString: distro,
    attempt: 1,
    isReconnection: false,
    windowId: 'window-1',
    windowWorkspace: '/home/user/project',
  };
}

/** A failure some later step gives, to tell which step ended the connect. */
function stepFailure(kind: string): Failed {
  return {
    kind,
    retryable: false,
    silent: false,
    userAlreadyNotified: false,
    hints: [],
    diagnostics: [],
  };
}

const ENVIRONMENT = {SHELL_VARIABLE: 'value'};

/** A proxy's answer for `port`, whose probe answers `live` and whose probes and release are recorded. */
function readyProxy(port: number, calls: string[], live = true): ProxyReady {
  return {
    kind: 'ready',
    port,
    connectionToken: `token-${String(port)}`,
    reachesServer: () => {
      calls.push(`reaches ${String(port)}`);
      return Promise.resolve(live);
    },
    release: () => {
      calls.push(`release ${String(port)}`);
    },
  };
}

/** Ports that connect `Ubuntu` through every step, each call recorded by name, with `changes` over them. */
function scene(changes: Partial<ConnectEnginePorts> = {}): {
  ports: ConnectEnginePorts;
  calls: string[];
  phases: ConnectPhase[];
  notices: string[];
  lines: string[];
  labelled: string[][];
} {
  const calls: string[] = [];
  const phases: ConnectPhase[] = [];
  const notices: string[] = [];
  const lines: string[] = [];
  const labelled: string[][] = [];
  const ports: ConnectEnginePorts = {
    onWindows: true,
    product: 'codium',
    commit: 'c0ffee',
    sessions: new Map(),
    versionAnswers: () => {
      calls.push('version');
      return Promise.resolve(true);
    },
    distros: () => {
      calls.push('distros');
      return Promise.resolve({
        kind: 'rows',
        rows: [distroRow('Ubuntu', true), distroRow('Debian')],
      });
    },
    unknownDistro: asTyped => {
      notices.push(asTyped);
    },
    registerLabels: rows => {
      labelled.push(rows.map(entry => entry.name));
    },
    proxy: {
      rejoin: request => {
        calls.push(`rejoin ${request.distro}`);
        return Promise.resolve({kind: 'none'});
      },
      ownOrJoin: request => {
        calls.push(
          `own ${request.distro} ${String(request.serverPort)} ${String(request.serverProcessId)} ${request.serverNode} ${request.commit}`,
        );
        return Promise.resolve(readyProxy(4100, calls));
      },
    },
    oldBuild: () => {
      calls.push('oldBuild');
      return Promise.resolve(undefined);
    },
    probe: distro => {
      calls.push(`probe ${distro.registeredName}`);
      return Promise.resolve({kind: 'probed'});
    },
    ensureServer: distro => {
      calls.push(`ensure ${distro.registeredName}`);
      return Promise.resolve({
        kind: 'ready',
        installFolder: '/home/user/.server/bin/c0ffee',
        acceptanceFlag: false,
        installedBefore: true,
      });
    },
    start: distro => {
      calls.push(`start ${distro.registeredName}`);
      return Promise.resolve({
        kind: 'started',
        port: 33000,
        processId: 812,
        connectionToken: 'server-token',
      });
    },
    nodeExecutable: (distro, installFolder) => {
      calls.push(`node ${distro.registeredName} ${installFolder}`);
      return Promise.resolve(true);
    },
    takeEnvironment: (distro, workspace) => {
      calls.push(`take ${distro.registeredName} ${String(workspace)}`);
      return Promise.resolve(ENVIRONMENT);
    },
    phase: phase => {
      phases.push(phase);
    },
    log: line => {
      lines.push(line);
    },
    logOnce: line => {
      lines.push(`once: ${line}`);
    },
    ...changes,
  };
  return {ports, calls, phases, notices, lines, labelled};
}

const TITLE = 'Starting VS Code in WSL ([Ubuntu](command:remote-wsl.showLog))';

/** A connection through the proxy port 4100 of the default scene. */
const CONNECTED: Connected = {
  address: {host: '127.0.0.1', port: 4100},
  connectionToken: 'token-4100',
  extensionHostEnv: ENVIRONMENT,
  environmentTunnels: [],
  trusted: false,
};

/** A session held for a distro, on proxy port `port`, whose probe answers `live`, its calls recorded in `calls`. */
function heldOn(port: number, calls: string[] = [], live = true): HeldSession {
  return {
    connected: {...CONNECTED, address: {host: '127.0.0.1', port}},
    proxy: readyProxy(port, calls, live),
  };
}

const NEVER = new AbortController().signal;

/** The kind of a connect's outcome, `connected` for a connection. */
function kindOf(outcome: Connected | Failed): string {
  return 'kind' in outcome ? outcome.kind : 'connected';
}

describe('remote-wsl connect engine (brief-wsl-connect §1, card #5226)', () => {
  it('F-6201 AC-5: a first connect runs the match, the probe, the server, the start, the node check and the proxy in order, and holds the session', async () => {
    const {ports, calls, phases} = scene();
    deepStrictEqual(
      [
        await connectWsl(inputFor('Ubuntu'), ports, NEVER),
        calls,
        phases,
        [...ports.sessions.keys()],
      ],
      [
        CONNECTED,
        [
          'distros',
          'rejoin Ubuntu',
          'oldBuild',
          'probe Ubuntu',
          'ensure Ubuntu',
          'start Ubuntu',
          'node Ubuntu /home/user/.server/bin/c0ffee',
          'own Ubuntu 33000 812 /home/user/.server/bin/c0ffee/node c0ffee',
          'take Ubuntu /home/user/project',
        ],
        [
          {name: 'startingSubsystem', progressTitle: TITLE},
          {name: 'startingServer', progressTitle: TITLE, barPosition: 90},
        ],
        ['Ubuntu'],
      ],
    );
  });

  it('F-6201 AC-4: a server installed by this connect starts its bar at 45 %, and the distro’s start has an indefinite bar', async () => {
    const {ports, phases} = scene({
      ensureServer: () =>
        Promise.resolve({
          kind: 'ready',
          installFolder: '/srv',
          acceptanceFlag: true,
          installedBefore: false,
        }),
    });
    await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(
      phases.map(each => each.barPosition),
      [undefined, 45],
    );
  });

  it('F-6201 AC-4: phaseOf gives the unpack its share of the bar and keeps the percent', () => {
    deepStrictEqual(phaseOf('unpackingPercent', TITLE, false, 50), {
      name: 'unpackingPercent',
      progressTitle: TITLE,
      percent: 50,
      barPosition: 23,
    });
  });

  it('F-6201 AC-12: a name that differs from a registered one only in case connects to it, and the title and proxy use the registered spelling', async () => {
    const {ports, calls, phases} = scene();
    await connectWsl(inputFor('uBUNTU'), ports, NEVER);
    deepStrictEqual(
      [
        calls.includes('probe Ubuntu'),
        phases[0]?.progressTitle,
        [...ports.sessions.keys()],
      ],
      [true, TITLE, ['uBUNTU']],
    );
  });

  it('F-6201 AC-13, AC-31: an unknown name shows S053 once with the name as written, gives a handled failure, and starts no distro and shows no phase', async () => {
    const {ports, calls, phases, notices} = scene();
    deepStrictEqual(
      [
        await connectWsl(inputFor('no-such-distro'), ports, NEVER),
        calls,
        phases,
        notices,
      ],
      [
        engineFailure('distroUnknown', {
          text: 'Unknown distro: no-such-distro',
          userAlreadyNotified: true,
        }),
        ['distros'],
        [],
        ['no-such-distro'],
      ],
    );
  });

  it('F-6201 7.E1 (reading-2348-case-tie): two registered names that differ only in case match neither name of a third case', async () => {
    const {ports, notices} = scene({
      distros: () =>
        Promise.resolve({
          kind: 'rows',
          rows: [distroRow('Ubuntu'), distroRow('UBUNTU')],
        }),
    });
    const outcome = await connectWsl(inputFor('ubuntu'), ports, NEVER);
    deepStrictEqual([kindOf(outcome), notices], ['distroUnknown', ['ubuntu']]);
  });

  it('F-6205 BR-4: every listed distro gets its formatter once the list is read, for an unknown name too, and a list with no row registers none', async () => {
    const known = scene();
    const unknown = scene();
    const empty = scene({distros: () => Promise.resolve({kind: 'noDistro'})});
    await connectWsl(inputFor('Ubuntu'), known.ports, NEVER);
    await connectWsl(inputFor('no-such-distro'), unknown.ports, NEVER);
    await connectWsl(inputFor('Ubuntu'), empty.ports, NEVER);
    deepStrictEqual(
      [known.labelled, unknown.labelled, empty.labelled],
      [[['Ubuntu', 'Debian']], [['Ubuntu', 'Debian']], []],
    );
  });

  it('F-6201 AC-13: a WSL with no distro, or a list that could not be read, is the unknown name too', async () => {
    const outcomes: string[] = [];
    for (const listed of [
      {kind: 'noDistro'},
      {kind: 'listFailed', status: 1, detail: 'broken'},
    ] as DistrosResult[]) {
      const {ports, notices} = scene({distros: () => Promise.resolve(listed)});
      const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
      outcomes.push(`${kindOf(outcome)} ${notices.join()}`);
    }
    deepStrictEqual(outcomes, ['distroUnknown Ubuntu', 'distroUnknown Ubuntu']);
  });

  it('F-6201 §1 step 2, F-6001 BR-7: off Windows with no outer hop the connect is a handled wslMissing that notes the platform in the log once; on a Windows with no wsl.exe it is wslMissing for the presenter; neither reads more', async () => {
    const offWindows = scene({onWindows: false});
    const noWsl = scene({
      distros: () =>
        Promise.resolve({
          kind: 'failed',
          failure: {kind: 'wslMissing', detail: 'not found'},
        }),
    });
    deepStrictEqual(
      [
        await connectWsl(inputFor('Ubuntu'), offWindows.ports, NEVER),
        offWindows.calls,
        offWindows.lines,
        await connectWsl(inputFor('Ubuntu'), noWsl.ports, NEVER),
        noWsl.calls,
      ],
      [
        engineFailure('wslMissing', {userAlreadyNotified: true}),
        [],
        [`once: ${NOT_WINDOWS_LINE}`],
        engineFailure('wslMissing'),
        [],
      ],
    );
  });

  it('F-6001 Q4 (S041): an editor with no commit, or a blank one, is refused before any session, list or distro is read', async () => {
    const outcomes: unknown[] = [];
    for (const commit of [undefined, '  ']) {
      const {ports, calls} = scene({commit});
      outcomes.push([
        await connectWsl(inputFor('Ubuntu'), ports, NEVER),
        calls,
      ]);
    }
    const refused = engineFailure('developmentBuild', {
      text: 'Running from dev not supported yet.',
    });
    deepStrictEqual(outcomes, [
      [refused, []],
      [refused, []],
    ]);
  });

  it('F-6201 §1 step 2: off Windows a target with an outer hop goes on to the match', async () => {
    const {ports, calls} = scene({onWindows: false});
    await connectWsl(
      inputFor('Ubuntu', {
        family: 'ssh-remote',
        target: {kind: 'plain', text: 'box'},
        rawHostString: 'box',
      }),
      ports,
      NEVER,
    );
    deepStrictEqual(calls[0], 'distros');
  });

  it('F-6201 BR-5: a held session whose proxy answers and reaches its server is returned at once, with nothing else read', async () => {
    const {ports, calls, phases} = scene();
    ports.sessions.set('Ubuntu', heldOn(4200, calls));
    deepStrictEqual(
      [await connectWsl(inputFor('Ubuntu'), ports, NEVER), calls, phases],
      [heldOn(4200).connected, ['version', 'reaches 4200'], []],
    );
  });

  it('F-6201 AC-32 (con6-held-probe): a held session whose proxy answers /version but whose probe does not reach its server, as after wsl --terminate, is dropped with its lease released, and the server is started again', async () => {
    const {ports, calls, lines} = scene();
    ports.sessions.set('Ubuntu', heldOn(4200, calls, false));
    const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(
      [
        outcome,
        calls.slice(0, 4),
        calls.includes('start Ubuntu'),
        ports.sessions.get('Ubuntu')?.proxy.port,
        lines,
      ],
      [
        CONNECTED,
        ['version', 'reaches 4200', 'release 4200', 'distros'],
        true,
        4100,
        ['the session of Ubuntu no longer answers, so it was dropped'],
      ],
    );
  });

  it('F-6201 AC-32 (con6-held-probe): a held session whose proxy does not answer /version is not probed, and its lease is released', async () => {
    const {ports, calls} = scene({
      versionAnswers: () => {
        calls.push('version');
        return Promise.resolve(false);
      },
    });
    ports.sessions.set('Ubuntu', heldOn(4200, calls));
    await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(calls.slice(0, 3), ['version', 'release 4200', 'distros']);
  });

  it('F-6201 AC-16, AC-32 (reading-2348-reresolve-check): a held session that no longer answers is dropped, and a distro still registered connects again', async () => {
    const answers: boolean[] = [false];
    const {ports, calls, lines} = scene({
      versionAnswers: () => Promise.resolve(answers.shift() ?? true),
    });
    ports.sessions.set('Ubuntu', heldOn(4200));
    const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(
      [
        outcome,
        calls.includes('start Ubuntu'),
        ports.sessions.get('Ubuntu')?.proxy.port,
        lines,
      ],
      [
        CONNECTED,
        true,
        4100,
        ['the session of Ubuntu no longer answers, so it was dropped'],
      ],
    );
  });

  it('F-6201 AC-33: a held session whose distro is gone ends with an unhandled failure carrying the S053 text, and no S053 notice', async () => {
    const {ports, notices} = scene({
      versionAnswers: () => Promise.resolve(false),
      distros: () =>
        Promise.resolve({kind: 'rows', rows: [distroRow('Debian')]}),
    });
    ports.sessions.set('Ubuntu', heldOn(4200));
    deepStrictEqual(
      [
        await connectWsl(inputFor('Ubuntu'), ports, NEVER),
        notices,
        ports.sessions.size,
      ],
      [engineFailure('distroUnknown', {text: 'Unknown distro: Ubuntu'}), [], 0],
    );
  });

  it('F-6201 AC-8: a helper that is there already is joined after the match, with no phase, probe or start', async () => {
    const {ports, calls, phases} = scene({
      proxy: {
        rejoin: () => Promise.resolve(readyProxy(4300, [])),
        ownOrJoin: () => Promise.reject(new Error('not asked')),
      },
    });
    const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(
      [outcome, calls, phases, ports.sessions.get('Ubuntu')?.proxy.port],
      [
        {
          ...CONNECTED,
          address: {host: '127.0.0.1', port: 4300},
          connectionToken: 'token-4300',
        },
        ['distros', 'take Ubuntu /home/user/project'],
        [],
        4300,
      ],
    );
  });

  it('F-6103 (brief §6): the old-build check’s failure ends the connect before any phase', async () => {
    const refusal = stepFailure('singleDistroOnly');
    const {ports, calls, phases} = scene({
      oldBuild: () => Promise.resolve(refusal),
    });
    deepStrictEqual(
      [await connectWsl(inputFor('Ubuntu'), ports, NEVER), calls, phases],
      [refusal, ['distros', 'rejoin Ubuntu'], []],
    );
  });

  it('F-6201 §1 steps 6 to 8: a failed probe, server or start is given as it is, and no later step runs', async () => {
    const outcomes: unknown[] = [];
    for (const [step, changes] of [
      ['probe', {probe: () => Promise.resolve(stepFailure('probeFailed'))}],
      [
        'ensure',
        {ensureServer: () => Promise.resolve(stepFailure('serverDownload'))},
      ],
      [
        'start',
        {start: () => Promise.resolve(stepFailure('serverStartFailed'))},
      ],
    ] as const) {
      const {ports, calls} = scene(changes);
      const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
      outcomes.push([step, kindOf(outcome), calls.at(-1)]);
    }
    deepStrictEqual(outcomes, [
      ['probe', 'probeFailed', 'oldBuild'],
      ['ensure', 'serverDownload', 'probe Ubuntu'],
      ['start', 'serverStartFailed', 'ensure Ubuntu'],
    ]);
  });

  it('F-6208 7.E3 (reading-2348-node-check): a start without the node executable is serverNodeMissing, and no proxy is asked', async () => {
    const {ports, calls} = scene({
      nodeExecutable: () => Promise.resolve(false),
    });
    deepStrictEqual(
      [
        await connectWsl(inputFor('Ubuntu'), ports, NEVER),
        calls.some(each => each.startsWith('own ')),
      ],
      [engineFailure('serverNodeMissing'), false],
    );
  });

  it('F-6208 7.E4: a proxy that does not start is proxyFailed, its reason only in the log; a cancel is a silent cancelled', async () => {
    const failing = scene({
      proxy: {
        rejoin: () => Promise.resolve({kind: 'none'}),
        ownOrJoin: () =>
          Promise.resolve({kind: 'proxyFailed', reason: 'no listener'}),
      },
    });
    const cancelling = scene({
      proxy: {
        rejoin: () => Promise.resolve({kind: 'none'}),
        ownOrJoin: () => Promise.resolve({kind: 'cancelled'}),
      },
    });
    deepStrictEqual(
      [
        await connectWsl(inputFor('Ubuntu'), failing.ports, NEVER),
        failing.lines,
        failing.ports.sessions.size,
        await connectWsl(inputFor('Ubuntu'), cancelling.ports, NEVER),
      ],
      [
        engineFailure('proxyFailed'),
        ['the proxy did not start: no listener'],
        0,
        engineFailure('cancelled', {silent: true}),
      ],
    );
  });

  it('F-6303 (D11): with no hand-over the window gets the default environment', async () => {
    const {ports} = scene({takeEnvironment: () => Promise.resolve(undefined)});
    const outcome = await connectWsl(inputFor('Ubuntu'), ports, NEVER);
    deepStrictEqual(
      'extensionHostEnv' in outcome ? outcome.extensionHostEnv : 'failed',
      {},
    );
  });
});
