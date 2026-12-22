import {deepStrictEqual} from 'node:assert';
import {createWslRunner, type WslProcessSpecification} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf8Output} from 'lib-wsl/testing/fake-wsl';
import {wslCliHost} from '../../src/cli/wsl-cli-host.ts';
import type {CliLine} from '../../src/cli/cli-host.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';

const UBUNTU = 'Ubuntu-24.04' as RegisteredDistro;
const NEVER = new AbortController().signal;

const PLACED = {
  node: '/home/user/.vscodium-server/bin/abc/node',
  entry: '/home/user/.vscodium-server/data/cli/1.0.0/devcontainer.js',
  preload: '/home/user/.vscodium-server/data/cli/1.0.0/cli-preload.js',
  editorModules: ['/home/user/.vscodium-server/bin/abc/node_modules'],
};

/** A host over a fake `wsl.exe` whose CLI run does `cliRun` and whose every other run exits 0. */
function hostOver(cliRun: FakeRun) {
  const fake = fakeWsl(specification =>
    specification.programArguments.includes('setsid')
      ? cliRun
      : {kind: 'exits', status: 0},
  );
  return {fake, host: wslCliHost(createWslRunner(fake), UBUNTU, PLACED)};
}

/** The arguments `wsl.exe` was given after `--exec`, for each process the fake started. */
function programsOf(started: readonly WslProcessSpecification[]): string[][] {
  return started.map(each => {
    const index = each.programArguments.indexOf('--exec');
    return each.programArguments.slice(index + 1);
  });
}

describe('the CLI host in a WSL distro (card containers-203, #2156, F-0207 BR-15)', () => {
  it('F-0207 BR-15: the placed CLI runs through setsid --wait, which keeps wsl.exe and its output for as long as the program runs, in a group of its own, and only the run’s variables cross into the distro, named in WSLENV', async () => {
    const {fake, host} = hostOver({
      kind: 'exits',
      stdout: utf8Output('4242\n{"outcome":"success"}\n'),
      status: 0,
    });
    await host.run(['up'], () => undefined, NEVER, undefined, {
      DOCKER_CONTEXT: 'desktop',
    });
    const [cliStart] = fake.started;
    const wslEnvironment = (cliStart?.environment.WSLENV ?? '').split(':');
    deepStrictEqual(
      [
        programsOf(fake.started)[0]?.slice(0, 10),
        cliStart?.environment.DOCKER_CONTEXT,
        [
          'DOCKER_CONTEXT',
          'ELECTRON_RUN_AS_NODE',
          'REMOTE_OSS_EDITOR_MODULES',
        ].every(name => wslEnvironment.includes(name)),
        wslEnvironment.includes('PATH'),
      ],
      [
        [
          'setsid',
          '--wait',
          'sh',
          '-c',
          'echo "$$"; exec "$@"',
          'sh',
          PLACED.node,
          '--require',
          PLACED.preload,
          PLACED.entry,
        ],
        'desktop',
        true,
        false,
      ],
    );
  });

  it('F-0207 BR-15: the leader’s process id is read off the first line and is no line of the CLI’s', async () => {
    const {host} = hostOver({
      kind: 'exits',
      stdout: utf8Output('4242\n{"outcome":"success"}\nmore\n'),
      status: 0,
    });
    const lines: CliLine[] = [];
    const outcome = await host.run(['up'], line => lines.push(line), NEVER);
    deepStrictEqual(
      [
        outcome,
        lines.filter(line => line.stream === 'stdout').map(line => line.line),
      ],
      [
        {kind: 'ran', result: '{"outcome":"success"}', status: 0},
        ['{"outcome":"success"}', 'more'],
      ],
    );
  });

  it('F-0207 BR-15: a cancel signals the leader’s whole group in the distro, TERM then KILL, and the last signal also ends wsl.exe so the run ends', async () => {
    const {fake, host} = hostOver({
      kind: 'printsUntilKilled',
      lines: ['4242', 'building'],
    });
    const controller = new AbortController();
    const running = host.run(['up'], () => undefined, controller.signal);
    await new Promise(resolve => setTimeout(resolve, 20));
    controller.abort();
    const outcome = await running;
    deepStrictEqual(
      [
        outcome.kind,
        programsOf(fake.started)
          .filter(program => program[0] === 'kill')
          .map(program => program.join(' ')),
      ],
      ['ran', ['kill -s TERM -- -4242', 'kill -s KILL -- -4242']],
    );
  });

  it('F-0207 BR-15: with no process id line nothing is signalled, and a start wsl.exe refuses is the run’s start failure', async () => {
    const silent = hostOver({kind: 'exits', status: 0});
    const silentRun = await silent.host.run(['up'], () => undefined, NEVER);
    const refused = hostOver({
      kind: 'failsToStart',
      error: {code: 'ENOENT', message: 'no wsl.exe'},
    });
    deepStrictEqual(
      [
        silentRun,
        programsOf(silent.fake.started).some(program => program[0] === 'kill'),
        (await refused.host.run(['up'], () => undefined, NEVER)).kind,
      ],
      [{kind: 'ran', result: undefined, status: 0}, false, 'spawnFailed'],
    );
  });

  it('F-0207 BR-15: output that comes in pieces after the leader’s line reaches the CLI’s lines whole', async () => {
    const encoder = new TextEncoder();
    const host = wslCliHost(
      {
        ...createWslRunner(fakeWsl(() => ({kind: 'exits', status: 0}))),
        start: () => {
          const listeners: Array<(chunk: Uint8Array) => void> = [];
          return Promise.resolve({
            kind: 'started' as const,
            process: {
              onOutput: listener => {
                listeners.push(listener);
              },
              onError: () => undefined,
              write: () => Promise.resolve(),
              endInput: () => undefined,
              kill: () => undefined,
              exited: (async () => {
                await new Promise(resolve => setImmediate(resolve));
                for (const piece of [
                  '4242\n{"outcome"',
                  ':"success"}\n',
                  'last\n',
                ]) {
                  for (const listener of listeners) {
                    listener(encoder.encode(piece));
                  }
                  await new Promise(resolve => setImmediate(resolve));
                }
                return {kind: 'exited' as const, status: 0};
              })(),
            },
          });
        },
      },
      UBUNTU,
      PLACED,
    );
    const lines: CliLine[] = [];
    const outcome = await host.run(['up'], line => lines.push(line), NEVER);
    deepStrictEqual(
      [outcome, lines.map(line => line.line)],
      [
        {kind: 'ran', result: '{"outcome":"success"}', status: 0},
        ['{"outcome":"success"}', 'last'],
      ],
    );
  });
});
