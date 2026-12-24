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

/** One call of the attached run: the target, the options, the event sink, the cancellation and the input. */
type AttachedCall = [
  AttachedCliTarget,
  RunUserCommandsOptions,
  (event: CliEvent) => void,
  AbortSignal,
  StdinOf | undefined,
];

const DONE_RESULT = {kind: 'done'} as const;

/** A bridge whose attached runs are recorded in `calls` and done; it answers nothing else. */
function recordingBridge(calls: AttachedCall[]): CliBridge {
  return {
    onClient: true,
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
      return Promise.resolve(DONE_RESULT);
    },
    applyTemplate: () =>
      Promise.reject(new Error('the row never applies a template')),
    outdated: () => Promise.reject(new Error('the row never checks versions')),
    templateMetadata: () =>
      Promise.reject(new Error('the row never reads template metadata')),
  };
}

/** The target the lifecycle holds for the attached container. */
const READY_TARGET: CliTarget = {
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

function onStdin(): void {
  void 0;
}

describe('the attached form of a lifecycle run (card 4387)', () => {
  it('coverage-4387: the bridge answers run-user-commands with the attached target naming the asked container, the terminal size only when the target has one, and the result of the attached run', async () => {
    const calls: AttachedCall[] = [];
    const bridge = recordingBridge(calls);
    const attached = attachedRunsBridge(bridge, ATTACHED_BASE);
    const cancellation = new AbortController().signal;
    const options: RunUserCommandsOptions = {stopForPersonalization: true};
    const withTerminal = await attached.runUserCommands(
      {...READY_TARGET, terminalSize: {rows: 24, columns: 80}},
      'asked-container',
      onEvent,
      cancellation,
      onStdin,
      options,
    );
    const withoutTerminal = await attached.runUserCommands(
      READY_TARGET,
      'asked-container',
      onEvent,
      cancellation,
    );
    deepStrictEqual(
      [withTerminal, withoutTerminal, calls, attached.up === bridge.up],
      [
        DONE_RESULT,
        DONE_RESULT,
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

  it("F-0602 AC-40 (c4505-bridge-copy): with a copy, each run reads the copy it is given in place of the attach file, inside the copy's life, and a run given no copy names none", async () => {
    const calls: AttachedCall[] = [];
    const events: string[] = [];
    const copies = ['/storage/attach-runs/first.json', undefined];
    const attached = attachedRunsBridge(
      recordingBridge(calls),
      ATTACHED_BASE,
      async lifecycleRun => {
        const copy = copies.shift();
        events.push(`made ${String(copy)}`);
        const result = await lifecycleRun(copy);
        events.push(`removed ${String(copy)} after ${String(calls.length)}`);
        return result;
      },
    );
    const cancellation = new AbortController().signal;
    for (let runs = 0; runs < 2; runs += 1) {
      await attached.runUserCommands(
        READY_TARGET,
        'asked-container',
        onEvent,
        cancellation,
      );
    }
    deepStrictEqual(
      [calls.map(([target]) => target), events],
      [
        [
          {
            ...ATTACHED_BASE,
            containerId: 'asked-container',
            overrideConfigFile: '/storage/attach-runs/first.json',
          },
          {...ATTACHED_BASE, containerId: 'asked-container'},
        ],
        [
          'made /storage/attach-runs/first.json',
          'removed /storage/attach-runs/first.json after 1',
          'made undefined',
          'removed undefined after 2',
        ],
      ],
    );
  });
});
