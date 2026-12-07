import {deepStrictEqual} from 'node:assert';
import {execChannelOver} from '../../src/exec/exec-channel.ts';
import {
  appleDialer,
  appleExecCommands,
  containerExecArguments,
} from '../../src/attach/apple-exec.ts';
import type {AppleContainer} from '../../src/attach/apple-containers.ts';
import {inspectedAppleContainer} from '../../src/attach/apple-state.ts';
import {
  applePayloadOf,
  applePickKeyOf,
} from '../../src/attach/apple-payload.ts';
import type {DecodedTarget} from 'lib-authority';
import {appleContainerFamilyOf} from '../../src/connect/register-connector.ts';
import type {EngineRunOutcome} from '../../src/engine/engine-host.ts';
import {engineAnswering} from './answering-engine.ts';
import {endsWith, fakeEngine, scriptRequest as request} from './fake-engine.ts';

const TARGET: AppleContainer = {name: 'web', image: 'nginx:1'};
const NEVER = new AbortController().signal;

/** The listing text of the CLI for containers named `names`. */
function listing(...names: string[]): EngineRunOutcome {
  return {
    kind: 'ran',
    status: 0,
    stdout: JSON.stringify(names.map(name => ({configuration: {id: name}}))),
    stderr: '',
  };
}

/** The authority the window holds, decoded, for a payload. */
function decodedOf(payload: string): DecodedTarget {
  return {
    family: 'apple-container',
    target: {payload},
    rawHostString: 'x',
  };
}

describe('the exec channel and the state of an Apple container window (card 3033, second part)', () => {
  it('F-0605 BR-11: the arguments are exec --interactive and the name, then the command, and no --user, --workdir or --env', () => {
    deepStrictEqual(containerExecArguments(TARGET, ['sh', '-c', 'true']), [
      'exec',
      '--interactive',
      'web',
      'sh',
      '-c',
      'true',
    ]);
  });

  it('F-0605 AC-14: a script runs through container exec with the prelude as its only command, a value reaches the container only as data on standard input, and the channel is named by the container', async () => {
    const engine = fakeEngine(endsWith(0));
    const channel = execChannelOver(engine, appleExecCommands(TARGET));
    await channel.runScript(
      request({environment: {TOKEN: "it's a s3cret"}}),
      () => undefined,
    );
    const [spawned] = engine.processes;
    deepStrictEqual(
      [
        channel.identity(),
        spawned?.argv.slice(0, 4),
        spawned?.argv.some(argument => argument.includes('s3cret')),
        spawned?.environment,
        spawned
          ?.stdin()
          .toString('utf8')
          .startsWith("export TOKEN='it'\\''s a s3cret'\necho hi"),
      ],
      ['web', ['exec', '--interactive', 'web', 'sh'], false, undefined, true],
    );
  });

  it('F-0605 AC-14: a tree is ended by the tree-kill script, a file is unpacked by tar -x, both through container exec', () => {
    const commands = appleExecCommands(TARGET);
    deepStrictEqual(
      [commands.treeKill(77).slice(0, 5), commands.copy('/home/user/.server')],
      [
        ['exec', '--interactive', 'web', 'sh', '-c'],
        [
          'exec',
          '--interactive',
          'web',
          'tar',
          '-x',
          '-f',
          '-',
          '-C',
          '/home/user/.server',
        ],
      ],
    );
  });

  it('F-0605 AC-14: the dialer starts the relay with the installed node through container exec, and refuses a socket target', async () => {
    const engine = fakeEngine(endsWith(0));
    const dialer = appleDialer(engine, TARGET, '/h/.s/node', '/h/.s/relay.js');
    const socket = dialer.dial({kind: 'socket', path: '/x'});
    const port = dialer.dial({kind: 'port', port: 4242});
    await Promise.resolve();
    deepStrictEqual(
      [
        await socket.catch((caught: unknown) => String(caught)),
        engine.processes.map(each => each.argv),
      ],
      [
        'Error: a socket target is not available in a container',
        [
          [
            'exec',
            '--interactive',
            'web',
            '/h/.s/node',
            '/h/.s/relay.js',
            '4242',
          ],
        ],
      ],
    );
    void port;
  });

  it('F-0605 AC-14: a container in the listing of the running containers is running, one that is not listed is missing, and a listing that fails or is no array is unreachable', async () => {
    const states = [];
    for (const answer of [
      listing('db', 'web'),
      listing('db'),
      {kind: 'ran' as const, status: 1, stdout: '', stderr: 'no service'},
      {kind: 'failed' as const, detail: 'spawn container ENOENT'},
      {kind: 'ran' as const, status: 0, stdout: 'text', stderr: ''},
    ]) {
      const {engine} = engineAnswering(answer);
      states.push(await inspectedAppleContainer(engine, TARGET, NEVER));
    }
    deepStrictEqual(states, [
      {status: 'running', startedAt: ''},
      'missing',
      'unreachable',
      'unreachable',
      'unreachable',
    ]);
  });

  it('F-0605 AC-14: the family is apple-container, its pick key is the target’s, and its disconnected label is the container’s name and image; a payload that is none gives neither', () => {
    const family = appleContainerFamilyOf();
    deepStrictEqual(
      [
        family.family,
        family.pickKeyOf(applePayloadOf(TARGET)),
        family.pickKeyOf('zz'),
        family.disconnectedSuffixOf(decodedOf(applePayloadOf(TARGET))),
        family.disconnectedSuffixOf(decodedOf('zz')),
        family.disconnectedSuffixOf(undefined),
      ],
      [
        'apple-container',
        applePickKeyOf(TARGET),
        undefined,
        'web (nginx:1)',
        undefined,
        undefined,
      ],
    );
  });
});
