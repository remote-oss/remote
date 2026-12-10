import {deepStrictEqual} from 'node:assert';
import {createWslRunner} from 'lib-wsl';
import {fakeWsl} from 'lib-wsl/testing/fake-wsl';
import {FOLDER, LISTS, NEVER, SHARE} from './distro-list.fixture.ts';
import type {EngineWslSettings} from '../../src/engine/engine-host-of.ts';
import {
  type FirstCheckHost,
  firstCheckHostOf,
} from '../../src/engine/first-check-host.ts';

const WSL_ON: EngineWslSettings = {executeInWSL: true, executeInWSLDistro: ''};
const WSL_OFF: EngineWslSettings = {
  executeInWSL: false,
  executeInWSLDistro: '',
};

/** The host for `folder` under `settings` on `platform`, the kind of it, and what each process started was given. */
async function hostFor(
  folder: string | undefined,
  settings: EngineWslSettings,
  platform = 'win32',
) {
  const fake = fakeWsl(() => LISTS);
  const host = await firstCheckHostOf(
    folder,
    {
      settings: () => settings,
      runner: createWslRunner(fake),
      engineSettings: () => ({DOCKER_CONTEXT: 'ctx-1'}),
    },
    platform,
    NEVER,
  );
  return {host, fake};
}

/** Runs `docker version` through `host`, which must be a distro's. */
async function dockerVersionIn(host: FirstCheckHost): Promise<void> {
  if (host.kind !== 'distro') {
    throw new Error(`the host is ${host.kind}`);
  }
  await host
    .engineFor('docker')
    .run(['version'], {kind: 'none'}, {cancellation: NEVER});
}

describe('where the first check of a local window runs (card #2157 part B, F-0207 7.E9, BR-15)', () => {
  it('F-0207 5.0: with executeInWSL off the check stays on this machine and starts no wsl.exe', async () => {
    const seen = await hostFor(FOLDER, WSL_OFF);
    deepStrictEqual([seen.host.kind, seen.fake.started.length], ['local', 0]);
  });

  it('F-0207 7.E9: with executeInWSL on, the check runs its program in the default distro after one list, with the settings’ engine variables', async () => {
    const seen = await hostFor(FOLDER, WSL_ON);
    await dockerVersionIn(seen.host);
    const run = seen.fake.started[1];
    deepStrictEqual(
      [
        seen.fake.started.length,
        run?.programArguments.slice(0, 6),
        run?.environment.DOCKER_CONTEXT,
      ],
      [2, ['-d', 'Ubuntu-24.04', '--cd', '~', '--exec', 'docker'], 'ctx-1'],
    );
  });

  it('F-0207 BR-19: a \\\\wsl$ folder checks in its own distro, whatever the setting', async () => {
    const seen = await hostFor(SHARE, WSL_OFF);
    await dockerVersionIn(seen.host);
    deepStrictEqual(seen.fake.started.at(-1)?.programArguments.slice(0, 2), [
      '-d',
      'Debian',
    ]);
  });

  it('F-0207 AC-20 (c5343-distro): the distro host carries its distro and choice, which the read before the reload uses: the default distro when executeInWSLDistro is empty, the named one when it is named', async () => {
    const empty = await hostFor(FOLDER, WSL_ON);
    const named = await hostFor(FOLDER, {
      executeInWSL: true,
      executeInWSLDistro: 'Debian',
    });
    const share = await hostFor(SHARE, WSL_OFF);
    function distroOf(host: FirstCheckHost): string[] | string {
      return host.kind === 'distro'
        ? [host.distro, host.choice.chosenBy]
        : host.kind;
    }
    deepStrictEqual([empty.host, named.host, share.host].map(distroOf), [
      ['Ubuntu-24.04', 'settings'],
      ['Debian', 'settings'],
      ['Debian', 'share'],
    ]);
  });

  it('F-0207 BR-17: a distro the list does not hold is refused, and nothing but the list ran', async () => {
    const seen = await hostFor(FOLDER, {
      executeInWSL: true,
      executeInWSLDistro: 'nosuch',
    });
    deepStrictEqual([seen.host.kind, seen.fake.started.length], ['refused', 1]);
  });

  it('F-0207 6.3: off Windows, with no folder, or with no WSL the check stays on this machine', async () => {
    const linux = await hostFor(FOLDER, WSL_ON, 'linux');
    const noFolder = await hostFor(undefined, WSL_ON);
    const noWsl = await firstCheckHostOf(FOLDER, undefined, 'win32', NEVER);
    deepStrictEqual(
      [linux.host.kind, noFolder.host.kind, noWsl.kind, linux.fake.started],
      ['local', 'local', 'local', []],
    );
  });
});
