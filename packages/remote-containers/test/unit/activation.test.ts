import {deepStrictEqual} from 'node:assert';
import type {ProposalName} from 'lib-authority';
import {createLogger} from 'lib-log';
import {recordingSetupPorts} from 'lib-authority/testing/recording-setup-ports';
import type {CommandEntry} from 'lib-identifiers';
import type {StandDownHost} from 'lib-standdown';
import type {PreflightDependencies} from '../../src/engine/preflight.ts';
import {
  activateContainers,
  type ContainersActivationInputs,
  type ContainersTable,
} from '../../src/activation.ts';

function command(name: string): CommandEntry {
  return {
    id: `remote-containers.${name}`,
    title: `%commands.${name}.title%`,
    palette: true,
    policy: 'silent',
  };
}

/** A stand-in for the surroundings of the Docker checks, made once per serving window. */
function preflightOf(label: string): PreflightDependencies {
  return {
    platform: 'linux',
    engineFor: () => {
      throw new Error(label);
    },
    dockerPath: () => label,
    dialogs: {
      installInWSL: () => Promise.resolve(),
      showError: () => Promise.resolve(undefined),
      showModal: () => Promise.resolve(undefined),
      openExternal: () => Promise.resolve(undefined),
      revealLog: () => undefined,
    },
    translate: template => template,
    setTimer: () => () => undefined,
    clock: () => 0,
    logger: createLogger(undefined, {minimumLevel: () => 'info'}),
    searchPath: () => '',
  };
}

const OTHER = 'ms-vscode-remote.remote-containers';

const TABLE = {
  commands: {alpha: command('alpha'), beta: command('beta')},
  standDown: {
    standsDownFor: OTHER,
    contextKey: 'remote-containers:standingDown',
  },
} satisfies ContainersTable<Record<string, CommandEntry>>;

/** The command that is registered once the window asks for it. */
const DEFERRED = {gamma: command('gamma')};

const BANNER = {
  displayName: 'Dev Containers',
  extensionVersion: '0.1.0',
  editorName: 'VSCodium',
  editorVersion: '1.139.0',
  editorCommit: 'abc',
};

/** What the fake surroundings saw, in the order it happened. */
interface Seen {
  events: string[];
  channelLines: string[];
  revealed: string[];
}

interface Options {
  otherRuns: boolean;
  missing?: readonly ProposalName[];
  gateThrows?: boolean;
  registerThrows?: boolean;
  warningAnswer?: string;
  /** Whether the user dismissed the setup notice before. */
  dismissed?: boolean;
  /** The value of `dev.containers.logLevel`, which changes between lines when it is a function. */
  logLevel?: () => unknown;
}

function surroundings(options: Options): {
  inputs: ContainersActivationInputs<typeof TABLE.commands, typeof DEFERRED>;
  seen: Seen;
} {
  const seen: Seen = {events: [], channelLines: [], revealed: []};
  function record(event: string): void {
    seen.events.push(event);
  }
  const standDown: StandDownHost = {
    isRunning: () => options.otherRuns,
    setContext: (contextKey, value) => {
      record(`context ${contextKey}=${String(value)}`);
      return Promise.resolve();
    },
    showWarning: (text, button) => {
      record(`warning ${text} / ${button}`);
      return Promise.resolve(options.warningAnswer);
    },
    revealExtension: extensionId => {
      seen.revealed.push(extensionId);
      return Promise.resolve();
    },
  };
  const inputs: ContainersActivationInputs<
    typeof TABLE.commands,
    typeof DEFERRED
  > = {
    table: TABLE,
    deferred: DEFERRED,
    standDownTexts: {warning: 'Another one runs', button: 'Show it'},
    standDown,
    logLevelSetting: options.logLevel ?? (() => 'info'),
    alsoLogTo: {write: () => undefined},
    commands: {
      registerCommand: commandId => {
        if (options.registerThrows === true) {
          throw new Error('cannot register');
        }
        seen.events.push(`register ${commandId}`);
        return {
          dispose: () => {
            seen.events.push(`unregister ${commandId}`);
          },
        };
      },
      showOutOfContext: () => undefined,
    },
    channels: {
      createOutputChannel: name => {
        seen.events.push(`channel ${name}`);
        return {
          appendLine: text => {
            seen.channelLines.push(text);
          },
          dispose: () => {
            seen.events.push('channel disposed');
          },
        };
      },
    },
    clock: () => new Date(2026, 9, 14, 0, 0, 0, 0).getTime(),
    banner: BANNER,
    preflight: () => {
      seen.events.push('preflight');
      return preflightOf('window');
    },
    trust: {
      isTrusted: () => {
        seen.events.push('trust isTrusted');
        return false;
      },
      request: () => {
        seen.events.push('trust request');
        return Promise.resolve(false);
      },
    },
    gate: logFailure => {
      seen.events.push('gate');
      if (options.gateThrows === true) {
        throw new Error('no editor');
      }
      logFailure('a failure of the setup');
      const ports = recordingSetupPorts(
        {
          extensionId: 'remote-oss.remote-containers',
          missing: options.missing ?? [],
          probed: ['resolvers', 'tunnels'],
        },
        seen.events,
      );
      return {
        ...ports,
        flags: {...ports.flags, dismissed: () => options.dismissed === true},
      };
    },
    handlers: () => {
      seen.events.push('handlers');
      return {
        alpha: {execute: () => undefined},
        beta: {execute: () => undefined},
        gamma: {execute: () => undefined},
      };
    },
  };
  return {inputs, seen};
}

describe('the activation', () => {
  it('F-0101.BR-10: the other extension runs: the key is set, one warning is shown, nothing is opened or registered', async () => {
    const {inputs, seen} = surroundings({otherRuns: true});
    const result = await activateContainers(inputs);
    deepStrictEqual(
      [result.kind, seen.events, seen.channelLines],
      [
        'standing',
        [
          'context remote-containers:standingDown=true',
          'warning Another one runs / Show it',
        ],
        [],
      ],
    );
  });

  it('F-0101.BR-10: the button of the warning reveals the other extension', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: true,
      warningAnswer: 'Show it',
    });
    await activateContainers(inputs);
    deepStrictEqual(seen.revealed, [OTHER]);
  });

  it('F-0101.BR-10: the other extension does not run: the key is cleared, then the channel, the setup and the commands, in that order', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    deepStrictEqual(
      [result.kind, seen.events],
      [
        'serving',
        [
          'context remote-containers:standingDown=false',
          'channel Dev Containers',
          'gate',
          'probe',
          'preflight',
          'handlers',
          'register remote-containers.alpha',
          'register remote-containers.beta',
        ],
      ],
    );
  });

  it('containers-03: the served window carries the surroundings of the Docker checks, made once for each mode', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    deepStrictEqual(
      [
        result.kind === 'serving'
          ? result.served.preflightIn('command').dockerPath()
          : undefined,
        result.kind === 'serving' &&
          result.served.preflightIn('command') ===
            result.served.preflightIn('command'),
        seen.events.filter(event => event === 'preflight'),
      ],
      ['window', true, ['preflight', 'preflight']],
    );
  });

  it('F-0106 AC-8: activation never asks for trust (BR-1), and the served window carries the port it was given', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    deepStrictEqual(
      [
        seen.events.filter(event => event.startsWith('trust')),
        result.kind === 'serving' ? result.served.trust : undefined,
      ],
      [[], inputs.trust],
    );
  });

  it('F-0101.BR-4: the log opens with the version line, then the two lines of the initialization, at the info level', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    await activateContainers(inputs);
    deepStrictEqual(
      seen.channelLines.slice(0, 3).map(line => line.replace(/^\S+ /, '')),
      [
        '[info] Dev Containers 0.1.0 in VSCodium 1.139.0 (abc).',
        '[info] Initializing configuration support...',
        '[info] Internal initialization of dev container support package...',
      ],
    );
  });

  it('F-0410 5.0: the second sink gets the lines of the log the channel gets, in the same order', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const also: string[] = [];
    await activateContainers({
      ...inputs,
      alsoLogTo: {write: line => also.push(line.message)},
    });
    deepStrictEqual(
      [
        also.slice(0, 3),
        seen.channelLines
          .slice(0, 3)
          .map(line => line.replace(/^\S+ \[info\] /, '')),
      ],
      [
        [
          'Dev Containers 0.1.0 in VSCodium 1.139.0 (abc).',
          'Initializing configuration support...',
          'Internal initialization of dev container support package...',
        ],
        also.slice(0, 3),
      ],
    );
  });

  it('F-0101.BR-9: a missing resolvers proposal is logged, named in the window and leaves both commands registered', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: false,
      missing: ['resolvers'],
    });
    const result = await activateContainers(inputs);
    deepStrictEqual(
      [
        seen.channelLines.some(line =>
          line.endsWith('Missing proposed APIs: resolvers'),
        ),
        result.kind === 'serving' ? result.served.missing : undefined,
        seen.events.filter(event => event.startsWith('register ')).length,
      ],
      [true, ['resolvers'], 2],
    );
  });

  it('F-0101.BR-9: a failure the setup reports is written to the log as an error', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    await activateContainers(inputs);
    deepStrictEqual(
      seen.channelLines.some(line =>
        line.endsWith('[error] a failure of the setup'),
      ),
      true,
    );
  });

  it('F-0101.BR-9: nothing missing writes no line about proposed APIs', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    await activateContainers(inputs);
    deepStrictEqual(
      seen.channelLines.filter(line => line.includes('Missing proposed APIs')),
      [],
    );
  });

  it('F-0101.BR-9: setupAgain probes again', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    if (result.kind === 'serving') {
      await result.setup;
      seen.events.length = 0;
      await result.served.setupAgain();
    }
    deepStrictEqual(seen.events, ['probe']);
  });

  it('F-0101.BR-9: at activation a dismissed notice stays silent', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: false,
      missing: ['resolvers'],
      dismissed: true,
    });
    const result = await activateContainers(inputs);
    if (result.kind === 'serving') {
      await result.setup;
    }
    deepStrictEqual(
      seen.events.filter(event => event === 'claim' || event === 'notice'),
      [],
    );
  });

  it('F-0101.BR-9: setupAgain, after a use that needed a proposal failed, tells the user though the notice was dismissed', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: false,
      missing: ['resolvers'],
      dismissed: true,
    });
    const result = await activateContainers(inputs);
    seen.events.length = 0;
    if (result.kind === 'serving') {
      await (
        await result.served.setupAgain()
      ).interaction;
    }
    deepStrictEqual(
      seen.events.filter(event => event === 'claim' || event === 'notice'),
      ['claim', 'notice'],
    );
  });

  it('F-0101.BR-9: the activation tells the user about a missing proposal once', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: false,
      missing: ['resolvers'],
    });
    const result = await activateContainers(inputs);
    if (result.kind === 'serving') {
      await result.setup;
    }
    deepStrictEqual(
      seen.events.filter(event => event === 'claim' || event === 'notice'),
      ['claim', 'notice'],
    );
  });

  it('F-0101.BR-9: a gate that throws fails the activation, closes the channel and registers nothing', async () => {
    const {inputs, seen} = surroundings({otherRuns: false, gateThrows: true});
    const failure = await activateContainers(inputs).catch(
      (caught: unknown) => (caught as Error).message,
    );
    deepStrictEqual(
      [failure, seen.events.filter(event => event.startsWith('register'))],
      ['no editor', []],
    );
  });

  it('F-0101.BR-9: a gate that throws closes the channel', async () => {
    const {inputs, seen} = surroundings({otherRuns: false, gateThrows: true});
    await activateContainers(inputs).catch(() => undefined);
    deepStrictEqual(seen.events.at(-1), 'channel disposed');
  });

  it('F-0101.BR-10: a registration that throws fails the activation and closes the channel', async () => {
    const {inputs, seen} = surroundings({
      otherRuns: false,
      registerThrows: true,
    });
    const failure = await activateContainers(inputs).catch(
      (caught: unknown) => (caught as Error).message,
    );
    deepStrictEqual(
      [failure, seen.events.at(-1)],
      ['cannot register', 'channel disposed'],
    );
  });

  it('F-0101.BR-2: activation is silent: no notice of its own is shown', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    await activateContainers(inputs);
    deepStrictEqual(
      seen.events.filter(event => event.startsWith('warning')),
      [],
    );
  });

  it('containers-01: the served window gives the handlers a logger that writes to the channel', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    await activateContainers({
      ...inputs,
      handlers: served => {
        served.logger.info('from a handler');
        return inputs.handlers(served);
      },
    });
    deepStrictEqual(
      seen.channelLines.at(-1)?.endsWith('[info] from a handler'),
      true,
    );
  });

  it('F-0708 BR-1, AC-4: the deferred command is not registered at activation; the first call registers it, a second registers nothing, and a dispose undoes both', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    function registered(): string[] {
      return seen.events.filter(event => event.startsWith('register '));
    }
    const atActivation = registered();
    if (result.kind === 'serving') {
      result.registerDeferred();
      result.registerDeferred();
    }
    const afterCalls = registered();
    seen.events.length = 0;
    if (result.kind === 'serving') {
      result.dispose();
    }
    deepStrictEqual(
      [atActivation, afterCalls, seen.events],
      [
        ['register remote-containers.alpha', 'register remote-containers.beta'],
        [
          'register remote-containers.alpha',
          'register remote-containers.beta',
          'register remote-containers.gamma',
        ],
        [
          'unregister remote-containers.alpha',
          'unregister remote-containers.beta',
          'unregister remote-containers.gamma',
          'channel disposed',
        ],
      ],
    );
  });

  it('containers-01: disposing the result unregisters every command once, then closes the channel once', async () => {
    const {inputs, seen} = surroundings({otherRuns: false});
    const result = await activateContainers(inputs);
    seen.events.length = 0;
    if (result.kind === 'serving') {
      result.dispose();
    }
    deepStrictEqual(seen.events, [
      'unregister remote-containers.alpha',
      'unregister remote-containers.beta',
      'channel disposed',
    ]);
  });
});

describe('the level of the log follows dev.containers.logLevel at every line (F-0104 AC-18, AC-25, BR-7a, card #4817)', () => {
  /** The lines a served window's logger writes at each level, in order, for the setting's values `values`. */
  async function levelsWritten(values: readonly unknown[]): Promise<string[]> {
    const value = {current: values[0]};
    const {inputs, seen} = surroundings({
      otherRuns: false,
      logLevel: () => value.current,
    });
    const result = await activateContainers(inputs);
    if (result.kind !== 'serving') {
      return [];
    }
    const written: string[] = [];
    for (const each of values) {
      value.current = each;
      const before = seen.channelLines.length;
      result.served.logger.trace('t');
      result.served.logger.debug('d');
      result.served.logger.info('i');
      written.push(
        seen.channelLines
          .slice(before)
          .map(line => line.replace(/^\S+ \[(\w+)\].*/, '$1'))
          .join('+'),
      );
    }
    return written;
  }

  it('F-0104 AC-18: with no value the log writes debug and above, and the default of the manifest is debug', async () => {
    deepStrictEqual(await levelsWritten([undefined, null, '']), [
      'debug+info',
      'debug+info',
      'debug+info',
    ]);
  });

  it('F-0104 AC-25, BR-7a: info, debug and trace are the levels they name, and any other value acts as info', async () => {
    deepStrictEqual(
      await levelsWritten(['info', 'debug', 'trace', 'INFO', 'verbose', 5]),
      ['info', 'debug+info', 'trace+debug+info', 'info', 'info', 'info'],
    );
  });

  it('F-0104 AC-25: a change of the value is read at the next line, with no reload', async () => {
    deepStrictEqual(await levelsWritten(['trace', 'info', 'trace']), [
      'trace+debug+info',
      'info',
      'trace+debug+info',
    ]);
  });
});
