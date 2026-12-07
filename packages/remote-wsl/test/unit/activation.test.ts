import {deepStrictEqual} from 'node:assert';
import type {CommandEntry, CommandHandler, CommandHost} from 'lib-identifiers';
import type {StandDownHost} from 'lib-standdown';
import {activateWsl, type WslActivationInputs} from '../../src/activation.ts';

const OTHER = 'other.wsl';
const STANDING_KEY = 'wsl.standingDown';

const COMMANDS = {
  connect: {
    id: 'remote-wsl.connect',
    title: '%connect%',
    palette: true,
    policy: 'silent',
  },
  showLog: {
    id: 'remote-wsl.showLog',
    title: '%showLog%',
    palette: true,
    policy: 'silent',
  },
} as const satisfies Readonly<Record<string, CommandEntry>>;

/** A window whose other extension runs or not, and what activation did in it. */
interface Scene {
  contexts: Array<[string, unknown]>;
  warnings: string[];
  registered: string[];
  inputs: WslActivationInputs<typeof COMMANDS>;
}

function sceneOf(otherRunning: boolean): Scene {
  const scene = {
    contexts: [],
    warnings: [],
    registered: [],
  } as unknown as Scene;
  const standDown: StandDownHost = {
    isRunning: extensionId => otherRunning && extensionId === OTHER,
    setContext: (contextKey, value) => {
      scene.contexts.push([contextKey, value]);
      return Promise.resolve();
    },
    showWarning: text => {
      scene.warnings.push(text);
      return Promise.resolve(undefined);
    },
    revealExtension: () => Promise.resolve(),
  };
  const commands: CommandHost = {
    registerCommand: commandId => {
      scene.registered.push(commandId);
      return {dispose: () => undefined};
    },
    showOutOfContext: () => undefined,
  };
  const quiet: CommandHandler = {execute: () => undefined};
  scene.inputs = {
    table: {
      commands: COMMANDS,
      runtimeCommandIds: ['remote-wsl.newWindow'],
      standDown: {standsDownFor: OTHER, contextKey: STANDING_KEY},
    },
    standDownTexts: {warning: 'stays inactive', button: 'Show Other Extension'},
    standDown,
    commands,
    handlers: {connect: quiet, showLog: quiet},
    runtimeHandler: () => quiet,
  };
  return scene;
}

describe('the activation of WSL (wsl.package)', () => {
  it('stands down first: with the other extension running it registers nothing', async () => {
    const scene = sceneOf(true);
    const outcome = await activateWsl(scene.inputs);
    deepStrictEqual(
      [outcome.kind, scene.registered, scene.contexts],
      ['standing', [], [[STANDING_KEY, true]]],
    );
  });

  it('F-6101 BR-1: serving registers every command of the table and every runtime command, and queries WSL for nothing: the only context key written is the stand-down key', async () => {
    const scene = sceneOf(false);
    const outcome = await activateWsl(scene.inputs);
    if (outcome.kind === 'serving') {
      outcome.dispose();
    }
    deepStrictEqual(
      [outcome.kind, scene.registered, scene.contexts],
      [
        'serving',
        ['remote-wsl.connect', 'remote-wsl.showLog', 'remote-wsl.newWindow'],
        [[STANDING_KEY, false]],
      ],
    );
  });
});
