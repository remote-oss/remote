import {deepStrictEqual} from 'node:assert';
import {installWslElevated} from '../../src/install-wsl.ts';
import {type FakeRun, fakeWsl} from '../../src/testing/fake-wsl.ts';

const NEVER = new AbortController().signal;

const POWERSHELL =
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/** The install over a fake whose PowerShell does `behaviour`. */
function installOver(behaviour: FakeRun, session = {}) {
  const fake = fakeWsl(() => behaviour, session);
  return {fake, ports: {spawner: fake.spawner, session: fake.session}};
}

describe('D1: the elevated install of WSL', () => {
  it('F-6101 7.E1: PowerShell starts the install elevated from the one wsl.exe of System32, and its status is given', async () => {
    const {fake, ports} = installOver({kind: 'exits', status: 0});
    const outcome = await installWslElevated(ports, NEVER);
    deepStrictEqual(
      [
        outcome,
        fake.started.map(each => [each.program, each.programArguments]),
      ],
      [
        {kind: 'exited', status: 0},
        [
          [
            POWERSHELL,
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Start-Process -FilePath 'C:\\Windows\\System32\\cmd.exe' -ArgumentList '/c','"C:\\Windows\\System32\\wsl.exe" --install' -Verb RunAs`,
            ],
          ],
        ],
      ],
    );
  });

  it('F-6101 AC-12: a declined elevation is a status that is not zero, given as it is', async () => {
    const {ports} = installOver({kind: 'exits', status: 1});
    deepStrictEqual(await installWslElevated(ports, NEVER), {
      kind: 'exited',
      status: 1,
    });
  });

  it('F-6101 BR-4: a 32-bit process on 64-bit Windows names the cmd.exe and wsl.exe of Sysnative, and a quote in the system root is doubled', async () => {
    const {fake, ports} = installOver(
      {kind: 'exits', status: 0},
      {
        environment: {
          SystemRoot: "C:\\Win'dows",
          PROCESSOR_ARCHITEW6432: 'AMD64',
        },
      },
    );
    await installWslElevated(ports, NEVER);
    deepStrictEqual(
      fake.started[0]?.programArguments[3],
      `Start-Process -FilePath 'C:\\Win''dows\\Sysnative\\cmd.exe' -ArgumentList '/c','"C:\\Win''dows\\Sysnative\\wsl.exe" --install' -Verb RunAs`,
    );
  });

  it('F-6101 BR-11: a SystemRoot that is no absolute path starts nothing and says so', async () => {
    const {fake, ports} = installOver(
      {kind: 'exits', status: 0},
      {environment: {SystemRoot: 'Win'}},
    );
    deepStrictEqual(
      [await installWslElevated(ports, NEVER), fake.started.length],
      [{kind: 'failed', detail: 'SystemRoot is not absolute'}, 0],
    );
  });

  it('F-6101 BR-4: without a SystemRoot nothing starts', async () => {
    const {fake, ports} = installOver(
      {kind: 'exits', status: 0},
      {environment: {}},
    );
    deepStrictEqual(
      [await installWslElevated(ports, NEVER), fake.started.length],
      [{kind: 'failed', detail: 'SystemRoot is not set'}, 0],
    );
  });

  it('F-6101 7.E1: a PowerShell that cannot start is a failure with the system’s message, and a text that is no error is shown as it is', async () => {
    const refused = installOver({
      kind: 'failsToStart',
      error: {code: 'ENOENT', message: 'spawn failed'},
    });
    const thrown = {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row is for a rejection that is no Error
      spawner: () => Promise.reject('plain text'),
      session: refused.fake.session,
    };
    deepStrictEqual(
      [
        await installWslElevated(refused.ports, NEVER),
        await installWslElevated(thrown, NEVER),
      ],
      [
        {kind: 'failed', detail: 'spawn failed'},
        {kind: 'failed', detail: 'plain text'},
      ],
    );
  });

  it('F-6101: a cancelled install ends PowerShell, and an already cancelled one does the same at once', async () => {
    const live = installOver({kind: 'printsUntilKilled', lines: []});
    const controller = new AbortController();
    const waiting = installWslElevated(live.ports, controller.signal);
    controller.abort();
    const late = installOver({kind: 'printsUntilKilled', lines: []});
    const outcomes = [
      await waiting,
      await installWslElevated(late.ports, AbortSignal.abort()),
    ];
    deepStrictEqual(
      outcomes.map(each => each.kind),
      ['exited', 'exited'],
    );
  });
});
