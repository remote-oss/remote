import {deepStrictEqual} from 'node:assert';
import type {Connected, Failed} from 'lib-authority';
import {createWslRunner} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf16Output} from 'lib-wsl/testing/fake-wsl';
import type {WslProcessSpecification} from 'lib-wsl';
import type {EngineWslSettings} from '../../src/engine/engine-host-of.ts';
import {inputOf, PAYLOAD, sceneOf, type Scene} from './connector.fixture.ts';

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

/** A scene on `platform` with the WSL settings `settings`, its `wsl.exe` doing `decide`, and what it was asked. */
function wslScene(
  settings: EngineWslSettings,
  platform = 'win32',
  decide: (specification: WslProcessSpecification) => FakeRun = listing,
): {scene: Scene; started: WslProcessSpecification[]; distroClis: string[]} {
  const fake = fakeWsl(decide);
  const distroClis: string[] = [];
  const scene = sceneOf(
    {},
    {
      clientPlatform: platform,
      wslHosts: bridge => ({
        runner: createWslRunner(fake),
        window: () => ({remoteName: undefined, distro: undefined}),
        settings: () => settings,
        cliFor: distro => {
          distroClis.push(distro);
          return bridge;
        },
      }),
    },
  );
  return {scene, started: fake.started, distroClis};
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
