import {deepStrictEqual} from 'node:assert';
import type {
  EngineOptions,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import type {SshHost} from '../../src/connect/ssh-connect.ts';
import {hostPrecheckPorts} from '../../src/volumes/host-precheck.ts';
import {unusedSshGnupg} from './connector-ssh.fixture.ts';

/** A host whose `git` answers `outcome`, with the programs it was made for and the runs it was given. */
function hostAnswering(outcome: EngineRunOutcome) {
  const made: string[] = [];
  const runs: Array<{
    argv: readonly string[];
    environment: EngineOptions['environment'];
    input: unknown;
  }> = [];
  const host: SshHost = {
    alias: 'devbox',
    gnupg: unusedSshGnupg(),
    shutdown: {send: () => Promise.resolve()},
    engineFor: program => {
      made.push(program);
      return {
        run: (argv, input, options) => {
          runs.push({argv, environment: options.environment, input});
          return Promise.resolve(outcome);
        },
        spawn: () => Promise.resolve({kind: 'failed', detail: 'no spawn'}),
      };
    },
    pathExists: () => Promise.resolve(true),
    dockerConfiguration: () => Promise.resolve(undefined),
    cliFor: () => {
      throw new Error('no CLI in these rows');
    },
    cliPorts: {
      spawn: () => {
        throw new Error(
          'the rows of the pre-check do not start a program on the host',
        );
      },
      killGroup: () => undefined,
    },
    volumeBridgeFor: () => {
      throw new Error(
        "the rows of the pre-check do not use the host's volumeBridgeFor",
      );
    },
    standIn: () => {
      throw new Error(
        "the rows of the pre-check do not use the host's standIn",
      );
    },
    exploreStorage: () => {
      throw new Error(
        "the rows of the pre-check do not use the host's exploreStorage",
      );
    },
    buildContext: () => {
      throw new Error(
        "the rows of the pre-check do not use the host's buildContext",
      );
    },
  };
  return {host, made, runs};
}

const SIGNAL = new AbortController().signal;

describe('the access pre-check of a clone on an SSH host (F-1302 AC-21)', () => {
  it('git runs on the host, through its exec server, with the arguments and the environment it is given', async () => {
    const {host, made, runs} = hostAnswering({
      kind: 'ran',
      status: 0,
      stdout: '',
      stderr: '',
    });
    const status = await hostPrecheckPorts(host).runGit(
      ['ls-remote', '--', 'https://github.com/o/r'],
      {GIT_TERMINAL_PROMPT: '0'},
      SIGNAL,
    );
    deepStrictEqual(
      [status, made, runs],
      [
        0,
        ['git'],
        [
          {
            argv: ['ls-remote', '--', 'https://github.com/o/r'],
            environment: {GIT_TERMINAL_PROMPT: '0'},
            input: {kind: 'none'},
          },
        ],
      ],
    );
  });

  it('a run that ends with a status gives it, one that ends on a signal gives null, and one that could not start gives null', async () => {
    const outcomes: EngineRunOutcome[] = [
      {kind: 'ran', status: 128, stdout: '', stderr: ''},
      {kind: 'ran', status: undefined, stdout: '', stderr: ''},
      {kind: 'failed', detail: 'the host refused the spawn'},
    ];
    const statuses: Array<number | null> = [];
    for (const outcome of outcomes) {
      statuses.push(
        await hostPrecheckPorts(hostAnswering(outcome).host).runGit(
          [],
          {},
          SIGNAL,
        ),
      );
    }
    deepStrictEqual(statuses, [128, null, null]);
  });

  it('no relay is opened on the host: its environment is empty and closing it does nothing', async () => {
    const relay = await hostPrecheckPorts(
      hostAnswering({kind: 'failed', detail: 'unused'}).host,
    ).openRelay();
    await relay.close();
    deepStrictEqual(relay.environment, {});
  });
});
