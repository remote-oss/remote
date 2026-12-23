import {deepStrictEqual} from 'node:assert';
import {
  CONTAINERS_POLICY,
  SSH_POLICY,
  sshPolicyFor,
  wslPolicy,
} from '../../src/index.ts';

describe('policy rows (card server-01 table)', () => {
  it('wslPolicy({scriptLessStartup: true}) -> installMode stepwise, cleanup {kind: onlyCurrentRemoveLeftovers}', () => {
    const record = wslPolicy({
      scriptLessStartup: true,
      environmentSetupPath: undefined,
    });
    deepStrictEqual(
      [record.installMode, record.cleanup],
      ['stepwise', {kind: 'onlyCurrentRemoveLeftovers'}],
    );
  });

  it('wslPolicy({scriptLessStartup: false}) -> installMode singleScript, cleanup {kind: onlyCurrentKeepLeftovers}', () => {
    const record = wslPolicy({
      scriptLessStartup: false,
      environmentSetupPath: undefined,
    });
    deepStrictEqual(
      [record.installMode, record.cleanup],
      ['singleScript', {kind: 'onlyCurrentKeepLeftovers'}],
    );
  });

  it('(con2-requirements) wslPolicy({scriptLessStartup: true}) runs no compatibility check: requirementsCheck none', () => {
    deepStrictEqual(
      wslPolicy({scriptLessStartup: true, environmentSetupPath: undefined})
        .requirementsCheck,
      'none',
    );
  });

  it('(con2-requirements) wslPolicy({scriptLessStartup: false}) keeps the bundled helper: requirementsCheck bundledHelper (the Alpine probe is an install parameter, apart from this choice)', () => {
    deepStrictEqual(
      wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined})
        .requirementsCheck,
      'bundledHelper',
    );
  });

  it('F-7902 rule 10, AC-29 (con7-no-prefetch): the WSL policy prefetches nothing in either mode, since no extension API reports an editor update (D7b, ruling-2348-no-update-signal)', () => {
    deepStrictEqual(
      [false, true].map(
        scriptLessStartup =>
          wslPolicy({scriptLessStartup, environmentSetupPath: undefined})
            .prefetch,
      ),
      [{kind: 'none'}, {kind: 'none'}],
    );
  });

  it('transport contracts 5.0: the SSH and WSL policies take identifiers only, and the SSH policy of a mode too', () => {
    deepStrictEqual(
      [
        SSH_POLICY.extensionEntries,
        sshPolicyFor('off').extensionEntries,
        wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined})
          .extensionEntries,
      ],
      ['identifiersOnly', 'identifiersOnly', 'identifiersOnly'],
    );
  });

  it('F-2401 (ruling-253-helper), F-6304 BR-10 (con3-requirements-by-mode): the SSH policy checks the requirements with the bundled helper, a mode of it too; the WSL policy does so in singleScript and not at all in stepwise', () => {
    deepStrictEqual(
      [
        SSH_POLICY.requirementsCheck,
        sshPolicyFor('off').requirementsCheck,
        wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined})
          .requirementsCheck,
        wslPolicy({scriptLessStartup: true, environmentSetupPath: undefined})
          .requirementsCheck,
      ],
      ['bundledHelper', 'bundledHelper', 'bundledHelper', 'none'],
    );
  });

  it('transport contracts 5.0: the SSH and WSL policies keep the umask they are given, and the SSH policy of a mode too', () => {
    deepStrictEqual(
      [
        SSH_POLICY.installUmask,
        sshPolicyFor('off').installUmask,
        wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined})
          .installUmask,
      ],
      ['inherit', 'inherit', 'inherit'],
    );
  });

  it('SSH_POLICY.cleanup -> {kind: keepNewest, count: 5}', () => {
    deepStrictEqual(SSH_POLICY.cleanup, {kind: 'keepNewest', count: 5});
  });

  it('Object.isFrozen(SSH_POLICY) and of its nested objects -> true', () => {
    deepStrictEqual(
      [
        Object.isFrozen(SSH_POLICY),
        Object.isFrozen(SSH_POLICY.downloadPlacement),
        Object.isFrozen(SSH_POLICY.verification),
        Object.isFrozen(SSH_POLICY.allowedExtraStartOptions),
        Object.isFrozen(SSH_POLICY.cleanup),
        Object.isFrozen(SSH_POLICY.prefetch),
        Object.isFrozen(CONTAINERS_POLICY),
        Object.isFrozen(CONTAINERS_POLICY.verification),
      ],
      [true, true, true, true, true, true, true, true],
    );
  });
});

describe('the SSH policy of a download mode (card connect-38)', () => {
  it('F-2405.AC-3: each mode gives hostFirst with that mode and the SSH policy otherwise', () => {
    deepStrictEqual(
      (['auto', 'always', 'off'] as const).map(mode => sshPolicyFor(mode)),
      (['auto', 'always', 'off'] as const).map(mode => ({
        ...SSH_POLICY,
        downloadPlacement: {kind: 'hostFirst', mode},
      })),
    );
  });

  it('F-6303 BR-14, F-7902 rule 11, F-6304 BR-12 (con3-wsl-start-options): the WSL policy allows the file watcher polling, the host proxy, the telemetry switch, the debug trace and a session of the server’s own, and the SSH policy none of them (con3-debug-policy)', () => {
    deepStrictEqual(
      [
        wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined})
          .allowedExtraStartOptions,
        wslPolicy({scriptLessStartup: true, environmentSetupPath: undefined})
          .allowedExtraStartOptions,
        SSH_POLICY.allowedExtraStartOptions,
      ],
      [
        [
          'fileWatcherPolling',
          'useHostProxy',
          'disableTelemetry',
          'debug',
          'newSession',
        ],
        [
          'fileWatcherPolling',
          'useHostProxy',
          'disableTelemetry',
          'debug',
          'newSession',
        ],
        [],
      ],
    );
  });

  it('F-2405 BR-1: the record of a mode is frozen like the shipped rows', () => {
    const record = sshPolicyFor('off');
    deepStrictEqual(
      [Object.isFrozen(record), Object.isFrozen(record.downloadPlacement)],
      [true, true],
    );
  });

  for (const [cell, expected] of [
    ['downloadPlacement', {kind: 'clientOnly'}],
    ['cache', 'kept'],
    ['verification', ['none']],
    ['environmentSetup', undefined],
    ['requirementsCheck', 'bundledHelper'],
    ['allowedExtraStartOptions', ['useHostProxy', 'forceDisableUserEnv']],
    ['extensionEntries', 'asWritten'],
    ['installUmask', '022'],
    ['cleanup', {kind: 'onlyCurrentKeepLeftovers'}],
    ['installMode', 'singleScript'],
    ['prefetch', {kind: 'none'}],
  ] as const) {
    it(`transport contracts 5.0: the containers policy cell ${cell} is ${JSON.stringify(expected)}`, () => {
      deepStrictEqual(CONTAINERS_POLICY[cell], expected);
    });
  }
});
