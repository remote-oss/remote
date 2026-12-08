import {deepStrictEqual} from 'node:assert';
import type {StandDownHost} from 'lib-standdown';
import {
  activateTunnels,
  type TunnelsActivationInputs,
} from '../../src/activation.ts';
import {COMMAND_ROWS, type CommandRow} from '../../src/commands.ts';
import type {LogChannel} from '../../src/output.ts';

const OTHER = 'ms-vscode.remote-server';
const STANDING_KEY = 'remote-tunnels.standingDown';

/** The rows the test registers in place of the package's empty table. */
const TEST_ROWS: readonly CommandRow[] = [
  {id: 'remote-tunnels.internal.getTunnelsList', run: () => undefined},
  {id: 'remote-tunnels.internal.connectToRemote', run: () => undefined},
];

/** A window whose other extension runs or not, and what the activation did in it. */
interface Scene {
  contexts: Array<[string, unknown]>;
  warnings: Array<[string, string]>;
  registered: string[];
  disposed: number;
  channelLooks: number;
  inputs: TunnelsActivationInputs;
}

function sceneOf(otherRunning: boolean): Scene {
  const scene = {
    contexts: [],
    warnings: [],
    registered: [],
    disposed: 0,
    channelLooks: 0,
  } as unknown as Scene;
  const host: StandDownHost = {
    isRunning: extensionId => otherRunning && extensionId === OTHER,
    setContext: (key, value) => {
      scene.contexts.push([key, value]);
      return Promise.resolve();
    },
    showWarning: (text, button) => {
      scene.warnings.push([text, button]);
      return Promise.resolve(undefined);
    },
    revealExtension: () => Promise.resolve(),
  };
  let channel: LogChannel | undefined;
  scene.inputs = {
    standsDownFor: OTHER,
    standingDownKey: STANDING_KEY,
    standDownTexts: {
      warning: 'stays inactive',
      button: 'Show Remote - Tunnels Extension',
    },
    standDown: host,
    rows: TEST_ROWS,
    register: commandRow => {
      scene.registered.push(commandRow.id);
      return {
        dispose: () => {
          scene.disposed += 1;
        },
      };
    },
    channel: () => {
      scene.channelLooks += 1;
      channel ??= {appendLine: () => undefined};
      return channel;
    },
  };
  return scene;
}

describe('the activation of Remote - Tunnels (tunnels.package)', () => {
  it('stands down: with the other extension running it registers nothing, shows one warning and sets the key', async () => {
    const scene = sceneOf(true);
    const outcome = await activateTunnels(scene.inputs);
    deepStrictEqual(
      [
        outcome.kind,
        scene.registered,
        scene.warnings,
        scene.contexts,
        scene.channelLooks,
      ],
      [
        'standing',
        [],
        [['stays inactive', 'Show Remote - Tunnels Extension']],
        [[STANDING_KEY, true]],
        0,
      ],
    );
  });

  it('serves: every row of the table is registered in order, the key clears, and dispose undoes every row', async () => {
    const scene = sceneOf(false);
    const outcome = await activateTunnels(scene.inputs);
    if (outcome.kind === 'serving') {
      outcome.dispose();
    }
    deepStrictEqual(
      [
        outcome.kind,
        scene.registered,
        scene.disposed,
        scene.warnings,
        scene.contexts,
        scene.channelLooks,
      ],
      [
        'serving',
        TEST_ROWS.map(commandRow => commandRow.id),
        TEST_ROWS.length,
        [],
        [[STANDING_KEY, false]],
        0,
      ],
    );
  });

  it('adds no command row of its own yet', () => {
    deepStrictEqual(COMMAND_ROWS, []);
  });
});
