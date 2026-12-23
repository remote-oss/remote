import {deepStrictEqual} from 'node:assert';
import type {ConnectPhase} from 'lib-authority';
import type {DistrosResult, ExecRequest, PathMapper, WslRunner} from 'lib-wsl';
import {
  enginePortsOf,
  VERSION_LIMIT_MILLISECONDS,
  type WslConnectRuntime,
} from '../../src/connect/connect-assembly.ts';
import type {MatchedDistro} from '../../src/connect/connect-engine.ts';
import {SILENCE_MILLISECONDS} from '../../src/connect/silence-watchdog.ts';
import {loggerInto, PROFILE} from './connect-fixtures.ts';

const NEVER = new AbortController().signal;

const UBUNTU: MatchedDistro = {
  kind: 'match',
  registeredName: 'Ubuntu',
  version: 2,
  isDefault: true,
};

/** A runner whose every run in a distro prints `printed` and exits 0; each request is kept. */
function runnerKeeping(
  execs: ExecRequest[],
  printed: readonly string[] = [],
): WslRunner {
  function unreached(): Promise<never> {
    return Promise.reject(new Error('not reached'));
  }
  return {
    locate: unreached,
    manage: unreached,
    setDefaultByWslconfig: unreached,
    start: unreached,
    exec: (request, onLine) => {
      execs.push(request);
      for (const line of printed) {
        onLine(line);
      }
      return Promise.resolve({kind: 'exited', status: 0});
    },
  };
}

/** What one scene saw. */
interface Seen {
  execs: ExecRequest[];
  timers: number[];
  notices: string[];
  versions: number[];
  lists: Array<{includeDockerDesktop: boolean}>;
  lines: string[];
}

/** The runtime of one scene, with `changes` over it. */
function runtimeOf(
  changes: Partial<WslConnectRuntime> = {},
  printed: readonly string[] = [],
): {runtime: WslConnectRuntime; seen: Seen} {
  const seen: Seen = {
    execs: [],
    timers: [],
    notices: [],
    versions: [],
    lists: [],
    lines: [],
  };
  const listed: DistrosResult = {kind: 'noDistro'};
  const runtime: WslConnectRuntime = {
    profile: PROFILE,
    override: undefined,
    windowsHome: 'C:\\Users\\user',
    clientFolder: 'C:\\Temp',
    server: Object.create(null) as WslConnectRuntime['server'],
    now: () => 0,
    operations: Object.create(null) as WslConnectRuntime['operations'],
    onWindows: true,
    product: 'codium',
    commit: 'c0ffee',
    runner: runnerKeeping(seen.execs, printed),
    mapper: Object.create(null) as PathMapper,
    inventory: {
      distros: (options: {includeDockerDesktop: boolean}) => {
        seen.lists.push(options);
        return Promise.resolve(listed);
      },
    },
    proxy: {
      rejoin: () => Promise.resolve({kind: 'none'}),
      ownOrJoin: () => Promise.resolve({kind: 'cancelled'}),
    },
    fetchVersion: (port: number) => {
      seen.versions.push(port);
      return Promise.resolve('c0ffee');
    },
    notifyError: (message: string) => {
      seen.notices.push(message);
    },
    registerLabels: () => undefined,
    translate: (text: string, ...values: string[]) =>
      values.reduce(
        (sofar, value, index) => sofar.replace(`{${String(index)}}`, value),
        text,
      ),
    settings: () => ({
      scriptLessStartup: false,
      polling: undefined,
      pollingInterval: undefined,
      useShellEnvironment: true,
    }),
    setTimer: (milliseconds: number) => {
      seen.timers.push(milliseconds);
      return () => undefined;
    },
    logger: loggerInto(seen.lines),
    ...changes,
  };
  return {runtime, seen};
}

describe('remote-wsl connect assembly (card #5226)', () => {
  it('F-6201 BR-5: a held session answers when its proxy’s /version is the client’s commit within the limit, and not otherwise', async () => {
    const answers: unknown[] = [];
    for (const [commit, answer] of [
      ['c0ffee', 'c0ffee'],
      ['c0ffee', 'beef'],
      ['c0ffee', undefined],
    ] as const) {
      const limits: number[] = [];
      const {runtime} = runtimeOf({
        commit,
        fetchVersion: (port, limit) => {
          limits.push(port, limit);
          return Promise.resolve(answer);
        },
      });
      const ports = enginePortsOf(
        runtime,
        {sessions: new Map(), logged: new Set()},
        () => undefined,
      );
      answers.push([await ports.versionAnswers(4100, NEVER), limits]);
    }
    const asked = [4100, VERSION_LIMIT_MILLISECONDS];
    deepStrictEqual(answers, [
      [true, asked],
      [false, asked],
      [false, asked],
    ]);
  });

  it('F-6001 Q4: with no commit, no proxy is asked for its version', async () => {
    const {runtime, seen} = runtimeOf({commit: undefined});
    const ports = enginePortsOf(
      runtime,
      {sessions: new Map(), logged: new Set()},
      () => undefined,
    );
    deepStrictEqual(
      [await ports.versionAnswers(4100, NEVER), seen.versions, ports.commit],
      [false, [], undefined],
    );
  });

  it('F-6205 BR-4: the connect registers the formatters through the runtime’s labels', () => {
    const {runtime} = runtimeOf();
    deepStrictEqual(
      enginePortsOf(
        runtime,
        {sessions: new Map(), logged: new Set()},
        () => undefined,
      ).registerLabels,
      runtime.registerLabels,
    );
  });

  it('F-6201 BR-1: the match reads every registered distro, Docker Desktop’s too', async () => {
    const {runtime, seen} = runtimeOf();
    await enginePortsOf(
      runtime,
      {sessions: new Map(), logged: new Set()},
      () => undefined,
    ).distros(NEVER);
    deepStrictEqual(seen.lists, [{includeDockerDesktop: true}]);
  });

  it('F-6201 AC-13 (S053): the unknown name is shown as written, with a backslash only between a link’s bracket and parenthesis', () => {
    const {runtime, seen} = runtimeOf();
    enginePortsOf(
      runtime,
      {sessions: new Map(), logged: new Set()},
      () => undefined,
    ).unknownDistro('no-such[x](command:y)');
    deepStrictEqual(seen.notices, ['Unknown distro: no-such[x]\\(command:y)']);
  });

  it('F-6103: the old-build hook lets every connect go on', async () => {
    const {runtime} = runtimeOf();
    deepStrictEqual(
      await enginePortsOf(
        runtime,
        {sessions: new Map(), logged: new Set()},
        () => undefined,
      ).oldBuild(UBUNTU, NEVER),
      undefined,
    );
  });

  it('F-6208 BR-9 (§5): a step in the distro runs on the registered distro under the 90 s silence watchdog', async () => {
    const {runtime, seen} = runtimeOf({}, ['$$=41']);
    const ports = enginePortsOf(
      runtime,
      {sessions: new Map(), logged: new Set()},
      () => undefined,
    );
    await ports.nodeExecutable(UBUNTU, '/srv', NEVER);
    deepStrictEqual(
      [
        seen.execs.map(each => [each.distro, each.environment]),
        seen.timers.includes(SILENCE_MILLISECONDS),
      ],
      [[['Ubuntu', {REMOTE_OSS_SERVER_NODE: '/srv/node'}]], true],
    );
  });

  it('F-6303 BR-11: the take uses the record only while useShellEnvironment is not false', async () => {
    const used: unknown[] = [];
    for (const useShellEnvironment of [true, false]) {
      const {runtime, seen} = runtimeOf({
        settings: () => ({
          scriptLessStartup: false,
          polling: undefined,
          pollingInterval: undefined,
          useShellEnvironment,
        }),
      });
      await enginePortsOf(
        runtime,
        {sessions: new Map(), logged: new Set()},
        () => undefined,
      ).takeEnvironment(
        UBUNTU,
        'vscode-remote://wsl%2Bubuntu/home/user',
        NEVER,
      );
      used.push(seen.execs[0]?.environment.REMOTE_OSS_ENV_USE);
    }
    deepStrictEqual(used, ['1', '0']);
  });

  it('the engine’s phases and log lines go to the connect’s listener and the log', () => {
    const phases: ConnectPhase[] = [];
    const {runtime, seen} = runtimeOf();
    const ports = enginePortsOf(
      runtime,
      {sessions: new Map(), logged: new Set()},
      phase => {
        phases.push(phase);
      },
    );
    ports.phase({name: 'installing'});
    ports.log('a line');
    deepStrictEqual([phases, seen.lines], [[{name: 'installing'}], ['a line']]);
  });

  it('F-6001 BR-7: a line logged once a window is written by the first connect that asks, and not by a later one', () => {
    const {runtime, seen} = runtimeOf();
    const memory = {sessions: new Map(), logged: new Set<string>()};
    for (const label of ['first', 'second']) {
      const ports = enginePortsOf(runtime, memory, () => undefined);
      ports.logOnce('the note');
      ports.log(label);
    }
    deepStrictEqual(seen.lines, ['the note', 'first', 'second']);
  });
});
