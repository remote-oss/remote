import {deepStrictEqual} from 'node:assert';
import type {Connected, Failed} from 'lib-authority';
import {createPathMapper, createWslRunner} from 'lib-wsl';
import {
  type FakeRun,
  fakeWsl,
  utf8Output,
  utf16Output,
} from 'lib-wsl/testing/fake-wsl';
import type {PathMapper, WslProcessSpecification} from 'lib-wsl';
import type {EngineWslSettings} from '../../src/engine/engine-host-of.ts';
import {devContainerPayloadOf} from '../../src/authority/payload.ts';
import {noEngineProgramOf} from '../../src/connect/connector.ts';
import {
  FIXTURE_STORAGE,
  FOLDER,
  inputOf,
  PAYLOAD,
  sceneOf,
  type Scene,
} from './connector.fixture.ts';

const LIST = utf16Output(
  [
    '  NAME            STATE           VERSION',
    '* Ubuntu-24.04    Running         2',
    '  Debian          Stopped         2',
  ].join('\r\n'),
);

/** What the fake `wsl.exe` does: the list prints the two distros, and anything else exits at once. */
function listing(specification: WslProcessSpecification): FakeRun {
  return specification.programArguments.includes('--list')
    ? {kind: 'exits', stdout: LIST, status: 0}
    : {kind: 'exits', status: 0};
}

/** A mapper that gives every Windows path under the distro's mount of its drive, as `wslpath -u` does. */
const MOUNTED: PathMapper = {
  toDistro: (windowsPath, distro) =>
    Promise.resolve({
      kind: 'mapped',
      mapped: {distro, linuxPath: `/mnt/c${windowsPath}`},
    }),
  toWindows: () => Promise.resolve({kind: 'notTranslatable', detail: 'unused'}),
};

/** A scene on `platform` with the WSL settings `settings`, its `wsl.exe` doing `decide`, and what it was asked. */
function wslScene(
  settings: EngineWslSettings,
  platform = 'win32',
  decide: (specification: WslProcessSpecification) => FakeRun = listing,
  mapper: PathMapper = MOUNTED,
  containerSettings: Parameters<typeof sceneOf>[0] = {},
  preflight?: Parameters<typeof sceneOf>[1]['preflight'],
): {
  scene: Scene;
  started: WslProcessSpecification[];
  distroClis: string[];
  cliEnvironments: Array<Readonly<Record<string, string | undefined>>>;
} {
  const fake = fakeWsl(decide);
  const distroClis: string[] = [];
  const cliEnvironments: Array<Readonly<Record<string, string | undefined>>> =
    [];
  const scene = sceneOf(containerSettings, {
    clientPlatform: platform,
    ...(preflight === undefined ? {} : {preflight}),
    wslHosts: bridge => ({
      runner: createWslRunner(fake),
      settings: () => settings,
      engineSettings: () => ({DOCKER_CONTEXT: 'from-settings'}),
      mapper,
      cliFor: (distro, environment) => {
        distroClis.push(distro);
        cliEnvironments.push(environment);
        return bridge;
      },
    }),
  });
  return {scene, started: fake.started, distroClis, cliEnvironments};
}

function failedKind(result: Connected | Failed): string {
  return 'kind' in result ? result.kind : 'connected';
}

/** The arguments of the processes started, each as the program's name and whether it was the list. */
function processes(started: readonly WslProcessSpecification[]): string[] {
  return started.map(each =>
    each.programArguments.includes('--list')
      ? 'list'
      : each.programArguments.includes('docker')
        ? 'docker'
        : 'other',
  );
}

describe('the connector’s engine host per command (card containers-203, F-0207 BR-15, BR-17, BR-18)', () => {
  it('F-0207 BR-4, BR-18: with executeInWSL off on Windows, or on at all on Linux, nothing runs in WSL and the local engine and CLI are used', async () => {
    const outcomes = [];
    for (const [settings, platform] of [
      [{executeInWSL: false, executeInWSLDistro: 'Debian'}, 'win32'],
      [{executeInWSL: true, executeInWSLDistro: 'Debian'}, 'linux'],
    ] as const) {
      const {scene, started, distroClis} = wslScene(settings, platform);
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      outcomes.push([
        failedKind(result),
        started.length,
        distroClis.length,
        scene.engineFiles.length > 0,
        scene.cliEnvironments.length > 0,
      ]);
    }
    deepStrictEqual(outcomes, [
      ['connected', 0, 0, true, true],
      ['connected', 0, 0, true, true],
    ]);
  });

  it('F-0207 BR-3, BR-17: with executeInWSL on, the list is asked once for the command, and its engine and CLI are the registered distro’s', async () => {
    const {scene, started, distroClis} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'debian',
    });
    await scene.connector.connect(inputOf(PAYLOAD));
    const kinds = processes(started);
    deepStrictEqual(
      [
        kinds[0],
        kinds.filter(kind => kind === 'list').length,
        kinds.includes('docker'),
        started
          .filter(each => each.programArguments.includes('docker'))
          .every(each => each.programArguments.includes('Debian')),
        distroClis,
        scene.engineFiles,
        scene.cliEnvironments.length,
      ],
      ['list', 1, true, true, ['Debian'], [], 0],
    );
  });

  it('F-0207 AC-20, BR-3 (#6119): with executeInWSL on, a Windows folder’s connect on a Windows with no Docker of its own checks the engine with the distro’s program and connects, where the same connect with it off fails for the missing program', async () => {
    const noDocker = {
      platform: 'win32',
      programSearch: {
        environment: {PATH: 'C:\\Empty'},
        lookup: {windows: true, isFile: () => false},
      },
    };
    const windowsFolder = devContainerPayloadOf({
      ...FOLDER,
      hostPath: 'C:\\work\\proj',
      configFile: {
        ...FOLDER.configFile,
        fsPath: 'C:\\work\\proj\\.devcontainer\\devcontainer.json',
        external: 'file:///c%3A/work/proj/.devcontainer/devcontainer.json',
        path: '/c:/work/proj/.devcontainer/devcontainer.json',
      },
    });
    const outcomes = [];
    for (const executeInWSL of [true, false]) {
      const {scene} = wslScene(
        {executeInWSL, executeInWSLDistro: ''},
        'win32',
        listing,
        MOUNTED,
        {},
        noDocker,
      );
      const result = await scene.connector.connect(inputOf(windowsFolder));
      outcomes.push('kind' in result ? result.reason : 'connected');
    }
    deepStrictEqual(outcomes, ['connected', {id: 'S339'}]);
  });

  it('F-0207 BR-3, card #4979: the held connection of a connect with executeInWSL on says its engine runs in the distro, and one with it off says this machine', async () => {
    const distro = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'debian',
    });
    await distro.scene.connector.connect(inputOf(PAYLOAD));
    const local = wslScene({executeInWSL: false, executeInWSLDistro: ''});
    await local.scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [distro, local].map(each => {
        const held = each.scene.connector.heldConnection();
        return [held?.dockerPath, held?.engineHost];
      }),
      [
        ['docker', 'distro'],
        ['docker', 'local'],
      ],
    );
  });

  it('F-0207 BR-15, F-0411 AC-25: the CLI in the distro is given the folder and the configuration file as the distro reads them, the label pair names the Windows folder and the file in the distro, and only the pinned variables cross', async () => {
    const {scene, cliEnvironments} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'Debian',
    });
    await scene.connector.connect(inputOf(PAYLOAD));
    const [read] = scene.configurationReads;
    deepStrictEqual(
      [
        read?.target.workspaceFolder,
        read?.target.configFile,
        read?.target.idLabels,
        cliEnvironments.length > 0 &&
          cliEnvironments.every(
            environment =>
              !('HOME' in environment) && !('GITHUB_TOKEN' in environment),
          ),
      ],
      [
        '/mnt/c/work/proj',
        '/mnt/c/work/proj/.devcontainer/devcontainer.json',
        [
          'devcontainer.local_folder=/work/proj',
          'devcontainer.config_file=/mnt/c/work/proj/.devcontainer/devcontainer.json',
        ],
        true,
      ],
    );
  });

  it('F-0207 BR-15, F-0411 AC-25: a Windows folder, by its long name with spaces or by its 8.3 short name, reaches the CLI in the distro, for its read and for its up, only as the path wslpath prints for it, and the label keeps the folder as given', async () => {
    const temporary = 'C:\\Users\\measure\\AppData\\Local\\Temp';
    const mounted = '/mnt/c/Users/measure/AppData/Local/Temp';
    const longFile = `${temporary}\\c3022 wsl probe\\.devcontainer\\devcontainer.json`;
    const mountedFile = `${mounted}/c3022 wsl probe/.devcontainer/devcontainer.json`;
    // What wslpath -u printed for each in a distro on a Windows Server 2025 machine with 8.3 names on.
    const printed = new Map([
      [`${temporary}\\c3022 wsl probe`, `${mounted}/c3022 wsl probe`],
      [`${temporary}\\C3022W~1`, `${mounted}/C3022W~1`],
      [longFile, mountedFile],
    ]);
    const wslpath = fakeWsl(specification => {
      const linuxPath = printed.get(
        specification.programArguments.at(-1) ?? '',
      );
      return linuxPath === undefined
        ? {kind: 'exits', status: 1}
        : {kind: 'exits', stdout: utf8Output(`${linuxPath}\n`), status: 0};
    });
    const outcomes = [];
    for (const folder of [
      `${temporary}\\c3022 wsl probe`,
      `${temporary}\\C3022W~1`,
    ]) {
      const {scene} = wslScene(
        {executeInWSL: true, executeInWSLDistro: 'Debian'},
        'win32',
        listing,
        createPathMapper(createWslRunner(wslpath)),
      );
      await scene.connector.connect(
        inputOf(
          devContainerPayloadOf({
            ...FOLDER,
            hostPath: folder,
            configFile: {
              $mid: 1,
              scheme: 'file',
              fsPath: longFile,
              external:
                'file:///c%3A/Users/measure/AppData/Local/Temp/c3022%20wsl%20probe/.devcontainer/devcontainer.json',
              path: '/c:/Users/measure/AppData/Local/Temp/c3022 wsl probe/.devcontainer/devcontainer.json',
            },
          }),
        ),
      );
      const [read] = scene.configurationReads;
      const [prepared] = scene.prepared;
      outcomes.push([
        read?.target.workspaceFolder,
        read?.target.configFile,
        prepared?.distroFolder,
        prepared?.folder,
        prepared?.configFile,
      ]);
    }
    deepStrictEqual(outcomes, [
      [
        `${mounted}/c3022 wsl probe`,
        mountedFile,
        `${mounted}/c3022 wsl probe`,
        `${temporary}\\c3022 wsl probe`,
        mountedFile,
      ],
      [
        `${mounted}/C3022W~1`,
        mountedFile,
        `${mounted}/C3022W~1`,
        `${temporary}\\C3022W~1`,
        mountedFile,
      ],
    ]);
  });

  it('F-0207 BR-15, F-0201 AC-55: before trust, a relative dockerPath’s read runs on this machine with its own paths and no engine, and the reads after it run in the distro with the distro’s paths', async () => {
    const {scene} = wslScene(
      {executeInWSL: true, executeInWSLDistro: 'Debian'},
      'win32',
      listing,
      MOUNTED,
      {dockerPath: 'tools/dk'},
    );
    scene.trusted = false;
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.configurationReads.map(read => [
        read.target.workspaceFolder,
        read.target.configFile,
        read.target.dockerPath === noEngineProgramOf(FIXTURE_STORAGE),
      ]),
      [
        ['/work/proj', '/work/proj/.devcontainer/devcontainer.json', true],
        [
          '/mnt/c/work/proj',
          '/mnt/c/work/proj/.devcontainer/devcontainer.json',
          false,
        ],
      ],
    );
  });

  it('F-0207 BR-15, BR-18: a connect takes its origin from its payload, not from the window being resolved: a wsl window’s folder runs in that window’s distro with its own paths, and asks the mapper nothing', async () => {
    const asked: string[] = [];
    const {scene, distroClis} = wslScene(
      {executeInWSL: false, executeInWSLDistro: ''},
      'win32',
      listing,
      {
        ...MOUNTED,
        toDistro: (windowsPath, distro, cancellation) => {
          asked.push(windowsPath);
          return MOUNTED.toDistro(windowsPath, distro, cancellation);
        },
      },
    );
    const payload = devContainerPayloadOf({
      ...FOLDER,
      hostPath: '/home/u/proj',
      configFile: {
        $mid: 1,
        scheme: 'vscode-remote',
        external:
          'vscode-remote://wsl%2BDebian/home/u/proj/.devcontainer/devcontainer.json',
        path: '/home/u/proj/.devcontainer/devcontainer.json',
      },
    });
    await scene.connector.connect(inputOf(payload));
    const [read] = scene.configurationReads;
    deepStrictEqual(
      [
        distroClis,
        read?.target.workspaceFolder,
        read?.target.configFile,
        read?.target.idLabels[0],
        asked,
      ],
      [
        ['Debian'],
        '/home/u/proj',
        '/home/u/proj/.devcontainer/devcontainer.json',
        'devcontainer.local_folder=\\\\wsl.localhost\\Debian\\home\\u\\proj',
        [],
      ],
    );
  });

  it('F-1301 BR-9, F-0201 BR-11 7.E14: a wsl window’s folder under /mnt connects as a local Windows folder: its second check, engine and CLI run on this machine, and nothing runs in WSL', async () => {
    const {scene, started, distroClis} = wslScene(
      {executeInWSL: false, executeInWSLDistro: ''},
      'win32',
    );
    const payload = devContainerPayloadOf({
      ...FOLDER,
      hostPath: '/mnt/c/work/proj',
      configFile: {
        $mid: 1,
        scheme: 'vscode-remote',
        external:
          'vscode-remote://wsl%2BDebian/mnt/c/work/proj/.devcontainer/devcontainer.json',
        path: '/mnt/c/work/proj/.devcontainer/devcontainer.json',
      },
    });
    const result = await scene.connector.connect(inputOf(payload));
    deepStrictEqual(
      [
        failedKind(result),
        processes(started),
        distroClis,
        scene.engineFiles.length > 0,
        scene.cliEnvironments.length > 0,
      ],
      ['connected', [], [], true, true],
    );
  });

  it('F-0207 BR-15: in a distro the engine is the distro’s environment plus the settings’ engine variables: a host the payload pinned from Windows’ environment does not cross', async () => {
    const {scene, cliEnvironments, started} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'Debian',
    });
    await scene.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, host: 'tcp://127.0.0.1:2375'})),
    );
    const dockerRuns = started.filter(each =>
      each.programArguments.includes('docker'),
    );
    deepStrictEqual(
      [
        cliEnvironments,
        dockerRuns.length > 0 &&
          dockerRuns.every(
            each =>
              each.environment.DOCKER_CONTEXT === 'from-settings' &&
              each.environment.DOCKER_HOST === undefined,
          ),
      ],
      [[{DOCKER_CONTEXT: 'from-settings'}], true],
    );
  });

  it('F-0207 BR-15: a folder the distro has no path for ends the connect with the setup failure before anything runs in WSL but the list, and says why', async () => {
    const {scene, started} = wslScene(
      {executeInWSL: true, executeInWSLDistro: 'Debian'},
      'win32',
      listing,
      {
        ...MOUNTED,
        toDistro: () =>
          Promise.resolve({kind: 'notTranslatable', detail: 'no drive'}),
      },
    );
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(result),
        processes(started),
        scene.sink.lines.some(line =>
          line.message.endsWith(
            'has no path in its WSL distro: /work/proj: no drive',
          ),
        ),
      ],
      ['containerSetupFailed', ['list'], true],
    );
  });

  it('F-0207 BR-17: a distro the list does not hold is refused before anything runs in WSL, and the connect fails its setup', async () => {
    const {scene, started, distroClis} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'Arch',
    });
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(result),
        processes(started),
        distroClis,
        scene.engineFiles,
        scene.cliEnvironments.length,
        scene.sink.lines.some(line =>
          line.message.endsWith('was refused: no distro is named Arch'),
        ),
      ],
      ['containerSetupFailed', ['list'], [], [], 0, true],
    );
  });

  it('F-0207 BR-17, F-0106 6.11: a canonical path under a refused distro reads no configuration, falls back to the window’s root, and asks the list again next time', async () => {
    const {scene, started} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'Arch',
    });
    scene.windowRoot = '/workspaces/proj';
    const authority = `dev-container+${PAYLOAD}`;
    const paths = [
      await scene.connector.canonicalPathOf(authority, '/workspaces/proj/a.ts'),
      await scene.connector.canonicalPathOf(authority, '/workspaces/proj/b.ts'),
    ];
    deepStrictEqual(
      [paths, scene.configurationReads.length, processes(started)],
      [['/work/proj/a.ts', '/work/proj/b.ts'], 0, ['list', 'list']],
    );
  });

  it('F-0411 AC-10 (#4421), F-0207 BR-17: a trusted container recorded for a folder under a refused distro gives its paths with no local path nothing, since its engine cannot be asked', async () => {
    const {scene} = wslScene({
      executeInWSL: true,
      executeInWSLDistro: 'Arch',
    });
    scene.windowRoot = '/workspaces/proj';
    scene.trustStore = {trustedContainers: {c1c1c1c1c1c1c1c1: PAYLOAD}};
    deepStrictEqual(
      await scene.connector.canonicalPathOf(`dev-container+${PAYLOAD}`, '/tmp'),
      undefined,
    );
  });

  it('F-0207 BR-17: no default distro and a list that cannot be had are refused with their own reasons', async () => {
    const reasons: boolean[] = [];
    for (const [decide, reason] of [
      [
        () =>
          ({
            kind: 'exits',
            stdout: utf16Output(
              '  NAME      STATE      VERSION\r\n  Debian    Stopped    2',
            ),
            status: 0,
          }) as const,
        'WSL has no default distro',
      ],
      [
        () => ({kind: 'exits', status: 5}) as const,
        'wsl.exe --list ended with status 5',
      ],
    ] as const) {
      const {scene} = wslScene(
        {executeInWSL: true, executeInWSLDistro: ''},
        'win32',
        decide,
      );
      await scene.connector.connect(inputOf(PAYLOAD));
      reasons.push(
        scene.sink.lines.some(line =>
          line.message.endsWith(`refused: ${reason}`),
        ),
      );
    }
    deepStrictEqual(reasons, [true, true]);
  });

  it('F-0207 BR-17: a cancel while the list is asked ends the connect as cancelled, not as a refusal', async () => {
    const {scene} = wslScene(
      {executeInWSL: true, executeInWSLDistro: 'Debian'},
      'win32',
      () => ({kind: 'printsUntilKilled', lines: []}),
    );
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    await new Promise(resolve => setImmediate(resolve));
    scene.connector.cancel();
    deepStrictEqual(
      [
        failedKind(await connecting),
        scene.sink.lines.some(line => line.message.includes('was refused')),
        scene.sink.lines.some(line =>
          line.message.endsWith('was cancelled while its distro was looked up'),
        ),
      ],
      ['cancelled', false, true],
    );
  });
});
