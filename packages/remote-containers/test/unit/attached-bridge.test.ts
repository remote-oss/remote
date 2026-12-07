import {deepStrictEqual} from 'node:assert';
import type {
  AttachedCliTarget,
  CliTarget,
  RunUserCommandsOptions,
} from '../../src/cli/cli-arguments.ts';
import type {CliBridge} from '../../src/cli/cli-bridge.ts';
import type {StdinOf} from '../../src/cli/cli-host.ts';
import type {CliEvent} from '../../src/cli/cli-lines.ts';
import {attachedRunsBridge} from '../../src/connect/attached-bridge.ts';

/** The attached container the lifecycle holds; the bridge carries all of it but the container id and the terminal size. */
const ATTACHED_BASE: AttachedCliTarget = {
  containerId: 'base-container',
  configFile: '/dev/container/.devcontainer/devcontainer.json',
  dockerPath: '/usr/local/bin/docker',
  logLevel: 'info',
};

describe('the attached form of a lifecycle run (card 4387)', () => {
  it('coverage-4387: the bridge answers run-user-commands with the attached target naming the asked container, the terminal size only when the target has one, and the result of the attached run', async () => {
    const calls: Array<
      [
        AttachedCliTarget,
        RunUserCommandsOptions,
        (event: CliEvent) => void,
        AbortSignal,
        StdinOf | undefined,
      ]
    > = [];
    const doneResult = {kind: 'done'} as const;
    const bridge: CliBridge = {
      // eslint-disable-next-line id-length -- the bridge's method is named up
      up: () => Promise.reject(new Error('the row never runs up')),
      runUserCommands: () =>
        Promise.reject(new Error('the wrapped bridge is never asked directly')),
      readConfiguration: () =>
        Promise.reject(new Error('the row never reads a configuration')),
      setUp: () => Promise.reject(new Error('the row never sets up')),
      runAttachedUserCommands: (
        target,
        options,
        onEvent,
        cancellation,
        onStdin,
      ) => {
        calls.push([target, options, onEvent, cancellation, onStdin]);
        return Promise.resolve(doneResult);
      },
      applyTemplate: () =>
        Promise.reject(new Error('the row never applies a template')),
      outdated: () =>
        Promise.reject(new Error('the row never checks versions')),
      templateMetadata: () =>
        Promise.reject(new Error('the row never reads template metadata')),
    };
    const attached = attachedRunsBridge(bridge, ATTACHED_BASE);
    const readyTarget: CliTarget = {
      workspaceFolder: '',
      configFile: '/dev/container/.devcontainer/devcontainer.json',
      dockerPath: '/usr/local/bin/docker',
      idLabels: [],
      mountWorkspaceGitRoot: false,
      mountGitWorktreeCommonDir: false,
      features: {defaultFeatures: {}, lockfile: false},
      mounts: [],
      logLevel: 'info',
    };
    function onEvent(): void {
      void 0;
    }
    const cancellation = new AbortController().signal;
    function onStdin(): void {
      void 0;
    }
    const options: RunUserCommandsOptions = {stopForPersonalization: true};
    const withTerminal = await attached.runUserCommands(
      {...readyTarget, terminalSize: {rows: 24, columns: 80}},
      'asked-container',
      onEvent,
      cancellation,
      onStdin,
      options,
    );
    const withoutTerminal = await attached.runUserCommands(
      readyTarget,
      'asked-container',
      onEvent,
      cancellation,
    );
    deepStrictEqual(
      [withTerminal, withoutTerminal, calls, attached.up === bridge.up],
      [
        doneResult,
        doneResult,
        [
          [
            {
              ...ATTACHED_BASE,
              containerId: 'asked-container',
              terminalSize: {rows: 24, columns: 80},
            },
            options,
            onEvent,
            cancellation,
            onStdin,
          ],
          [
            {...ATTACHED_BASE, containerId: 'asked-container'},
            {},
            onEvent,
            cancellation,
            undefined,
          ],
        ],
        true,
      ],
    );
  });
});
