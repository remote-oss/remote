import {deepStrictEqual} from 'node:assert';
import {createWslRunner} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf16Output} from 'lib-wsl/testing/fake-wsl';
import type {EngineWslSettings} from '../../src/engine/engine-host-of.ts';
import {firstCheckHostOf} from '../../src/engine/first-check-host.ts';

const NEVER = new AbortController().signal;
const FOLDER = 'c:\\work\\app';
const SHARE = '\\\\wsl$\\Debian\\home\\u\\app';
const LISTS: FakeRun = {
  kind: 'exits',
  stdout: utf16Output(
    [
      '  NAME            STATE           VERSION',
      '* Ubuntu-24.04    Running         2',
      '  Debian          Stopped         2',
    ].join('\r\n'),
  ),
  status: 0,
};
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

describe('where the first check of a local window runs (card #2157 part B, F-0207 7.E9, BR-15)', () => {
  it('F-0207 5.0: with executeInWSL off the check stays on this machine and starts no wsl.exe', async () => {
    const seen = await hostFor(FOLDER, WSL_OFF);
    deepStrictEqual([seen.host.kind, seen.fake.started.length], ['local', 0]);
  });

  it('F-0207 7.E9: with executeInWSL on, the check runs its program in the default distro after one list, with the settings’ engine variables', async () => {
    const seen = await hostFor(FOLDER, WSL_ON);
    if (seen.host.kind !== 'distro') {
      throw new Error(`the host is ${seen.host.kind}`);
    }
    await seen.host
      .engineFor('docker')
      .run(['version'], {kind: 'none'}, {cancellation: NEVER});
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
    if (seen.host.kind !== 'distro') {
      throw new Error(`the host is ${seen.host.kind}`);
    }
    await seen.host
      .engineFor('docker')
      .run(['version'], {kind: 'none'}, {cancellation: NEVER});
    deepStrictEqual(seen.fake.started.at(-1)?.programArguments.slice(0, 2), [
      '-d',
      'Debian',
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
