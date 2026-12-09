import {deepStrictEqual} from 'node:assert';
import {createWslRunner} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf16Output} from 'lib-wsl/testing/fake-wsl';
import {distroRouteOf} from '../../src/open/distro-route.ts';
import {portsOf, setup} from './reopen.fixture.ts';

const LIST = utf16Output(
  [
    '  NAME            STATE           VERSION',
    '* Ubuntu-24.04    Running         2',
    '  Debian          Stopped         2',
  ].join('\r\n'),
);

/** The route for the window `authority`, its `wsl.exe` running `run`, or with no WSL, and what its ports were made for. */
async function routeOf(
  authority: string | undefined,
  run: FakeRun | 'no WSL' = {kind: 'exits', stdout: LIST, status: 0},
): Promise<{outcome: unknown; listed: number}> {
  const fake = fakeWsl(() =>
    run === 'no WSL' ? {kind: 'exits', status: 0} : run,
  );
  const hosts = run === 'no WSL' ? undefined : {runner: createWslRunner(fake)};
  const {ports} = portsOf(setup());
  const made: string[] = [];
  const route = await distroRouteOf(
    authority,
    hosts,
    (given, distro, windowAuthority) => {
      made.push(`${String(given === hosts)} ${distro} ${windowAuthority}`);
      return ports;
    },
    new AbortController().signal,
  );
  return {
    outcome:
      route.kind === 'routed'
        ? {kind: 'routed', given: route.ports === ports, made}
        : route,
    listed: fake.started.length,
  };
}

describe('the distro route of Reopen in Container in a WSL window (F-1301 BR-9)', () => {
  it('F-1301 BR-9: the window’s distro, once WSL’s list holds it, gives the ports made for its registered spelling and the window’s authority', async () => {
    deepStrictEqual(await routeOf('wsl+debian'), {
      outcome: {
        kind: 'routed',
        given: true,
        made: ['true Debian wsl+debian'],
      },
      listed: 1,
    });
  });

  it('F-1301 BR-9: no WSL on this editor, no authority, or an authority that names no distro is refused before WSL is asked', async () => {
    const refused = {
      kind: 'refused',
      reason: 'the window names no distro this editor can reach',
    };
    deepStrictEqual(
      [
        await routeOf('wsl+Debian', 'no WSL'),
        await routeOf(undefined),
        await routeOf('ssh-remote+devbox'),
        await routeOf('wsl+'),
      ],
      [
        {outcome: refused, listed: 0},
        {outcome: refused, listed: 0},
        {outcome: refused, listed: 0},
        {outcome: refused, listed: 0},
      ],
    );
  });

  it('F-0207 BR-17: a distro the list doesn’t hold, and a list that cannot be read, are refused with their reasons', async () => {
    deepStrictEqual(
      [
        (await routeOf('wsl+Gone')).outcome,
        (await routeOf('wsl+Debian', {kind: 'exits', status: 1})).outcome,
      ],
      [
        {kind: 'refused', reason: 'WSL holds no distro named Gone'},
        {
          kind: 'refused',
          reason:
            'the list of WSL distros could not be read: wsl.exe --list ended with status 1',
        },
      ],
    );
  });
});
