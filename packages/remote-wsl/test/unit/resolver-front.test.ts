import {deepStrictEqual} from 'node:assert';
import type {ConnectInput, ConnectPhase, Failed} from 'lib-authority';
import {
  type ConnectEnginePorts,
  engineFailure,
} from '../../src/connect/connect-engine.ts';
import {
  wslConnectorOf,
  wslPresenterOf,
  wslStageTextOf,
} from '../../src/connect/resolver-front.ts';

/** A translation that marks each text and fills its places. */
function translate(text: string, ...values: string[]): string {
  const filled = values.reduce(
    (sofar, value, index) => sofar.replace(`{${String(index)}}`, value),
    text,
  );
  return `«${filled}»`;
}

const INPUT: ConnectInput = {
  target: {distro: 'Ubuntu'},
  rawHostString: 'Ubuntu',
  attempt: 1,
  isReconnection: false,
  windowId: 'window-1',
  windowWorkspace: undefined,
};

/** Engine ports that answer only the list, with `listed`; no other step is reached by these rows. */
function listingPorts(
  listed: ConnectEnginePorts['distros'],
  notices: string[] = [],
): ConnectEnginePorts {
  function unreached(): Promise<never> {
    return Promise.reject(new Error('not reached'));
  }
  return {
    onWindows: true,
    product: 'codium',
    commit: 'c0ffee',
    sessions: new Map(),
    versionAnswers: unreached,
    distros: listed,
    unknownDistro: asTyped => {
      notices.push(asTyped);
    },
    registerLabels: () => undefined,
    proxy: {rejoin: unreached, ownOrJoin: unreached},
    oldBuild: unreached,
    probe: unreached,
    ensureServer: unreached,
    start: unreached,
    nodeExecutable: unreached,
    takeEnvironment: unreached,
    phase: () => undefined,
    log: () => undefined,
    logOnce: () => undefined,
  };
}

const PHASE: ConnectPhase = {name: 'startingSubsystem', progressTitle: 'title'};

/** A connector whose connects list distros with `listed` and keep each connect's signal in `signals`. */
function connectorKeeping(
  signals: AbortSignal[],
  listed: (
    cancellation: AbortSignal,
  ) => ReturnType<ConnectEnginePorts['distros']>,
): ReturnType<typeof wslConnectorOf> {
  return wslConnectorOf({
    portsOf: (...given) => {
      const cancellation = given[1];
      signals.push(cancellation);
      return listingPorts(() => listed(cancellation));
    },
    revealLog: () => undefined,
  });
}

describe('remote-wsl resolver front (card #5226)', () => {
  it('F-6201 AC-2, AC-4, F-6301 5.0: each stage has its text, and the stages that show the title alone have none', () => {
    deepStrictEqual(
      (
        [
          {name: 'startingSubsystem'},
          {name: 'downloadingLocally'},
          {name: 'unpackingServer'},
          {name: 'unpackingPercent', percent: 41.6},
          {name: 'downloadingInDistro', percent: 30},
          {name: 'downloadingInDistro'},
          {name: 'installing'},
          {name: 'startingServer'},
        ] as ConnectPhase[]
      ).map(phase => wslStageTextOf(phase, translate)),
      [
        '«Starting Linux Subsystem»',
        '«Downloading server...»',
        '«Unpacking server...»',
        '«Unpacking: 42%»',
        '«Downloading: 30%»',
        '«Downloading: 0%»',
        '',
        '',
      ],
    );
  });

  it('F-6208 7.E1 to 7.E4: a start failure shows its table text, another its own text, and one with neither the closed-server text, each with the terminal detail', async () => {
    const shown: string[][] = [];
    const presenter = wslPresenterOf({
      showModalError: (message, detail) => {
        shown.push([message, detail]);
        return Promise.resolve(undefined);
      },
      translate,
    });
    const outcomes: unknown[] = [];
    for (const failed of [
      engineFailure('serverNodeMissing'),
      engineFailure('developmentBuild', {
        text: 'Running from dev not supported yet.',
      }),
      engineFailure('serverDownload'),
    ] as Failed[]) {
      outcomes.push(await presenter.present(failed));
    }
    const detail = '«Check WSL terminal for more details.»';
    deepStrictEqual(
      [outcomes, shown, presenter.textOf?.(engineFailure('serverStartFailed'))],
      [
        ['handled', 'handled', 'handled'],
        [
          ['«Did not receive location of the remote node executable»', detail],
          ['Running from dev not supported yet.', detail],
          ['«VS Code Server for WSL closed unexpectedly.»', detail],
        ],
        '«VS Code Server for WSL closed unexpectedly.»',
      ],
    );
  });

  it('F-6201 §1: a connect runs the engine on the ports made for it, and its phases reach every listener until it unsubscribes', async () => {
    const heard: string[] = [];
    const notices: string[] = [];
    const connector = wslConnectorOf({
      portsOf: phase => {
        phase(PHASE);
        return listingPorts(() => Promise.resolve({kind: 'noDistro'}), notices);
      },
      revealLog: () => undefined,
    });
    const stop = connector.onPhase(phase => {
      heard.push(`first ${phase.name}`);
    });
    connector.onPhase(phase => {
      heard.push(`second ${phase.name}`);
    });
    const first = await connector.connect(INPUT);
    stop();
    await connector.connect(INPUT);
    deepStrictEqual(
      ['kind' in first ? first.kind : 'connected', notices, heard],
      [
        'distroUnknown',
        ['Ubuntu', 'Ubuntu'],
        [
          'first startingSubsystem',
          'second startingSubsystem',
          'second startingSubsystem',
        ],
      ],
    );
  });

  it('F-6201 §1: cancel ends the running connect’s signal, and a cancel with none running does nothing', async () => {
    const signals: AbortSignal[] = [];
    const connector = connectorKeeping(
      signals,
      cancellation =>
        new Promise(resolve => {
          cancellation.addEventListener('abort', () => {
            resolve({kind: 'noDistro'});
          });
        }),
    );
    connector.cancel();
    const running = connector.connect(INPUT);
    connector.cancel();
    await running;
    connector.cancel();
    deepStrictEqual(
      signals.map(each => each.aborted),
      [true],
    );
  });

  it('F-6201 AC-3: the details are the WSL log, and a WSL connect has no transport whose loss it reports', () => {
    const revealed: string[] = [];
    const connector = wslConnectorOf({
      portsOf: () => listingPorts(() => Promise.resolve({kind: 'noDistro'})),
      revealLog: () => {
        revealed.push('log');
      },
    });
    connector.revealDetails();
    connector.onTransportLost(() => undefined)();
    connector.onTransportClosed(() => undefined)();
    deepStrictEqual(revealed, ['log']);
  });

  it('F-6201 §1: a connect that throws leaves no connect running, so a later cancel ends nothing', async () => {
    const signals: AbortSignal[] = [];
    const connector = connectorKeeping(signals, () =>
      Promise.reject(new Error('list broke')),
    );
    const thrown = await connector
      .connect(INPUT)
      .catch((error: unknown) => error);
    connector.cancel();
    deepStrictEqual(
      [
        thrown instanceof Error ? thrown.message : thrown,
        signals.map(each => each.aborted),
      ],
      ['list broke', [false]],
    );
  });
});
