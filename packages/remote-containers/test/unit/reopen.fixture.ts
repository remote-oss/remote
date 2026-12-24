/**
 * @fileoverview The fakes of the open commands' tests: the ports of Reopen in Container over a setup a row steers, and
 * what they recorded.
 */

import {
  devContainerPayloadOf,
  devContainerTargetOf,
} from '../../src/authority/payload.ts';
import type {WizardOutcome} from '../../src/authoring/wizard-stages.ts';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {CliFailure, ConfigurationResult} from '../../src/cli/cli-lines.ts';
import {decodeAuthority} from 'lib-authority';
import type {PickerAnswer} from '../../src/config/choose-configuration.ts';
import type {
  DaemonFigures,
  HostRequirements,
} from '../../src/engine/host-requirements.ts';
import {admitsWindow} from '../../src/open/command-window.ts';
import type {ReopenPorts} from '../../src/open/reopen-ports.ts';
import type {WorkspaceRead} from '../../src/open/workspace-folders.ts';
import type {TrustOutcome} from '../../src/trust/trust-gate.ts';
import {handOverChosen} from '../../src/open/reload.ts';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {rebuildHandoffsOn} from './handoff-kinds.fixture.ts';
import {SHIPPED_MANIFEST} from './shipped-manifest.ts';
import {unusedSshGnupg} from './connector-ssh.fixture.ts';

/** The folder the rows open. */
export const FOLDER = '/w/p';
/** Its configuration file. */
export const CONFIG = '/w/p/.devcontainer/devcontainer.json';
/** The text of the progress that shows while the checks take long. */
export const START =
  '[Reading Dev Container Configuration (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")';
/** What the CLI reads of that configuration. */
export const CONFIGURATION: ConfigurationResult = {
  kind: 'configuration',
  configuration: {},
  workspaceFolder: '/workspaces/p',
  workspaceMount: undefined,
  mergedConfiguration: undefined,
};

/** The pieces a row steers, and what the fakes recorded. */
export interface Setup {
  calls: string[];
  /** What the daemon has; none when `docker info` can't be read. Roomy unless a row narrows it. */
  daemon: DaemonFigures | undefined;
  /** What the label of the folder's existing container records; none when there is none. */
  containerRequired: HostRequirements | undefined;
  /** The text of the configuration file, as the step reads it. */
  configText: string | undefined;
  /** Whether the user accepts the dialog of host requirements. */
  requirementsAccepted: boolean;
  /** The dialogs of host requirements shown: message, detail and the accepting button. */
  requirementDialogs: Array<[string, string, string]>;
  /** The results the next reads give, in turn, before `read` is the answer. */
  readQueue: Array<ConfigurationResult | CliFailure>;
  /** Whether each read of the configuration asked for the merged one. */
  mergedReads: Array<boolean | undefined>;
  /** The queries of the host requirements check, in order. */
  requirementQueries: string[];
  commands: Array<{command: string; parameters: unknown[]}>;
  lines: string[];
  read: ConfigurationResult | CliFailure;
  check: 'proceed' | 'stopped';
  context: string | undefined;
  existing: string[];
  /** What the picker answers, and what the notices and dialogs showed. */
  pick: PickerAnswer;
  shown: string[];
  contents: Record<string, string>;
  remoteName: string | undefined;
  /** The window URI the window's retry opens, as a Recovery Container window gives one; none for any other window. */
  recoveryRetry: string | undefined;
  /** The window URIs the command opened in this window, in order. */
  reopenedAt: string[];
  folders: Array<{scheme: string; fsPath: string; path?: string}>;
  /** The window's workspace file; none for a folder window. */
  workspaceFile: {scheme: string; fsPath: string; path?: string} | undefined;
  /** The details of the modal information dialogs the command showed. */
  modals: string[];
  /** What the workspace file reads as, the details of the Cancel/Continue dialogs shown, and what the user answers. */
  workspaceRead: WorkspaceRead;
  /** The workspace files whose text was read, in order. */
  workspaceReads: string[];
  /** The path functions of the client the rows run as; the machine's own unless a row says another. */
  clientPath: Pick<typeof path, 'join'>;
  confirms: string[];
  continueAnswer: boolean;
  trust: TrustOutcome;
  /** The command titles the trust check was asked for. */
  titles: string[];
  /** What the intent store was asked to write, and whether it refuses. */
  updates: unknown[];
  intentFailure: unknown;
  /** What the activation's probe found missing, and what the probe after it finds. */
  missing: string[];
  missingAfter: string[];
  waitOnTrust: Promise<void>;
  rejects: string | undefined;
  dockerPath: unknown;
  /** What the worktree setting's user value is. */
  mountGitWorktreeCommonDir: unknown;
  waitOnCheck: Promise<void>;
  /** What the first reading of a configuration waits for; later readings do not wait. */
  waitOnRead: Promise<void>;
  /** Holds the engine's answer to the question of which engine the window is pinned to. */
  waitOnEngine: Promise<void>;
  /** How the wizard ends, and the configuration files it leaves in the folder when it runs. */
  wizard: WizardOutcome;
  wizardLeaves: string[];
  targets: unknown[];
  /** The order of the progress and the open, as far as the rows on them look. */
  order: string[];
  /** The Cancel callbacks of the progresses shown. */
  cancels: Array<() => void>;
  /** What the progress asked the clock for. */
  timers: Array<{milliseconds: number; callback: () => void}>;
  /** How many times the window told the shutdown helper that it leaves its container. */
  left: number;
  /** The payloads the window handed over to the shutdown helper before reloading into them. */
  handedOver: string[];
  /** How many times the window took a hand-over back. */
  released: number;
  /** What the engine's pin fails with, when it fails. */
  engineFailure: Error | undefined;
  /** The control manifest the download gives, and what the user answers to the warning about a Feature in it. */
  manifest: string;
  warnAnswer: 'learnMore' | 'cancel';
  /** What the editor's exec server for the window comes to: a refusal with its reason, or the host's ports. */
  route: {kind: 'refused'; reason: string} | {kind: 'routed'};
  /** The failure of the folder's WSL distro, as the settings name it now; none when it can be had or isn't used. */
  distroRefusal: string | undefined;
  /** The folders whose WSL distro the command looked up, in order. */
  distroLookups: string[];
}

/** A setup of a trusted local window on the folder, with its configuration and a passing engine. */
export function setup(): Setup {
  return {
    calls: [],
    commands: [],
    lines: [],
    read: CONFIGURATION,
    check: 'proceed',
    context: undefined,
    existing: [CONFIG],
    pick: {kind: 'picked', index: 0},
    shown: [],
    contents: {},
    remoteName: undefined,
    recoveryRetry: undefined,
    reopenedAt: [],
    folders: [{scheme: 'file', fsPath: FOLDER}],
    workspaceFile: undefined,
    modals: [],
    workspaceRead: {kind: 'text', text: '{"folders": [{"path": "."}]}'},
    workspaceReads: [],
    clientPath: path,
    confirms: [],
    continueAnswer: true,
    trust: 'trusted',
    titles: [],
    updates: [],
    intentFailure: undefined,
    missing: [],
    missingAfter: [],
    waitOnTrust: Promise.resolve(),
    rejects: undefined,
    dockerPath: 'docker',
    mountGitWorktreeCommonDir: undefined,
    waitOnCheck: Promise.resolve(),
    waitOnRead: Promise.resolve(),
    waitOnEngine: Promise.resolve(),
    daemon: {cpus: 4096, memory: 1024 ** 5, nvidia: false},
    containerRequired: undefined,
    configText: undefined,
    requirementsAccepted: true,
    requirementDialogs: [],
    requirementQueries: [],
    mergedReads: [],
    readQueue: [],
    cancels: [],
    wizard: {kind: 'cancelled'},
    wizardLeaves: [],
    targets: [],
    order: [],
    timers: [],
    left: 0,
    handedOver: [],
    released: 0,
    engineFailure: undefined,
    manifest: '{"disallowedFeatures":[]}',
    warnAnswer: 'cancel',
    route: {kind: 'routed'},
    distroRefusal: undefined,
    distroLookups: [],
  };
}

/** What the wizard gives when it wrote the configuration `CONFIG` into the folder. */
export const WRITTEN_IN_FOLDER: WizardOutcome = {
  kind: 'written',
  files: ['.devcontainer/devcontainer.json'],
  target: '/w/p',
  place: 'workspace',
};

/** The ports over a setup; each call that reaches a port is recorded in `calls`. */
export function portsOf(state: Setup): {ports: ReopenPorts; sink: MemorySink} {
  const held = rebuildHandoffsOn(new MemoryFiles(), undefined, 'host');
  const sink = new MemorySink();
  const ports: ReopenPorts = {
    platformOf: () => 'linux',
    clientPath: state.clientPath,
    requirements: {
      daemonFigures: () => {
        state.requirementQueries.push('daemonFigures');
        return Promise.resolve(state.daemon);
      },
      containerRequirements: () => {
        state.requirementQueries.push('containerRequirements');
        return Promise.resolve(state.containerRequired);
      },
      imageMissing: () => Promise.resolve(undefined),
      readText: () => Promise.resolve(state.configText),
      confirm: (message, detail, acceptLabel) => {
        state.requirementDialogs.push([message, detail, acceptLabel]);
        return Promise.resolve(state.requirementsAccepted);
      },
      translate: template => template,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    clock: () => 1000,
    authoring: {
      execute: folder => {
        state.calls.push(`wizard ${folder}`);
        state.existing.push(...state.wizardLeaves);
        return Promise.resolve(state.wizard);
      },
    },
    gate: {
      missing: state.missing,
      setupAgain: () => {
        state.calls.push('setupAgain');
        return Promise.resolve({decision: {missing: state.missingAfter}});
      },
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    window: {
      remoteName: () => state.remoteName,
      admits: commandId =>
        admitsWindow(SHIPPED_MANIFEST, commandId, state.remoteName, {
          isRecoveryContainer: state.recoveryRetry !== undefined,
        }),
      folders: () =>
        state.folders.map(folder => ({path: folder.fsPath, ...folder})),
      workspaceFile: () =>
        state.workspaceFile === undefined
          ? undefined
          : {path: state.workspaceFile.fsPath, ...state.workspaceFile},
      serializedFile: file => ({
        $mid: 1,
        fsPath: file,
        external: `file://${file}`,
        path: file,
        scheme: 'file',
      }),
      recoveryRetry: () => state.recoveryRetry,
      reopenAt: uri => {
        state.reopenedAt.push(uri);
        return Promise.resolve();
      },
    },
    informModal: text => {
      state.modals.push(text);
      return Promise.resolve();
    },
    readWorkspaceFile: file => {
      state.workspaceReads.push(file);
      return Promise.resolve(state.workspaceRead);
    },
    confirmModal: text => {
      state.confirms.push(text);
      return Promise.resolve(state.continueAnswer);
    },
    translate: template => template,
    ensureTrusted: async title => {
      state.titles.push(title);
      state.calls.push('ensureTrusted');
      await state.waitOnTrust;
      return state.trust;
    },
    intents: {
      ...held,
      store: {
        ...held.store,
        leave: (key, value) => {
          state.calls.push('storeIntent');
          state.order.push('store');
          if (state.intentFailure !== undefined) {
            // The row on a rejection that is not an error needs exactly that.
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
            return Promise.reject(state.intentFailure);
          }
          state.updates.push([key, value]);
          return Promise.resolve();
        },
      },
    },
    now: () => 1000,
    config: {
      files: {
        list: folder => {
          const entries = new Map<string, 'file' | 'folder'>();
          for (const file of state.existing) {
            const relative = file.slice(FOLDER.length + 1).split('/');
            const parent = [FOLDER, ...relative.slice(0, -1)].join('/');
            if (parent === folder) {
              entries.set(relative.at(-1) ?? '', 'file');
            }
            for (let depth = 1; depth < relative.length; depth += 1) {
              const above = [FOLDER, ...relative.slice(0, depth - 1)].join('/');
              if (above === folder) {
                entries.set(relative[depth - 1] ?? '', 'folder');
              }
            }
          }
          return Promise.resolve(
            [...entries].map(([name, kind]) => ({name, kind})),
          );
        },
        read: file =>
          Promise.resolve(Buffer.from(state.contents[file] ?? '{"image":"i"}')),
        exists: () => Promise.resolve(true),
      },
      surfaces: {
        pick: rows => {
          state.shown.push(`pick ${String(rows.length)}`);
          return Promise.resolve(state.pick);
        },
        dialogs: {
          showError: (message, detail) => {
            state.shown.push(`error ${message}${detail}`);
            return Promise.resolve(undefined);
          },
          revealLog: () => undefined,
        },
        showWarning: () => Promise.resolve(undefined),
        openPreview: () => Promise.resolve(),
      },
      useTemplate: () => Promise.resolve(),
      compare: (left, right) => left.localeCompare(right, 'en'),
      translate: template => template,
    },
    settings: {
      dockerPath: () => state.dockerPath,
      mountGitWorktreeCommonDir: () => state.mountGitWorktreeCommonDir,
      defaultFeatures: () => undefined,
      lockfile: () => undefined,
    },
    engine: {
      firstCheck: async (base, dialogs, cancellation) => {
        state.calls.push(`firstCheck ${String(base)}`);
        await state.waitOnCheck;
        return cancellation?.aborted === true ? 'stopped' : state.check;
      },
      pinnedEngine: async () => {
        state.calls.push('pinnedEngine');
        await state.waitOnEngine;
        return state.engineFailure === undefined
          ? {...(state.context === undefined ? {} : {context: state.context})}
          : Promise.reject(state.engineFailure);
      },
    },
    dialogs: {
      installInWSL: () => Promise.resolve(),
      showError: (message, detail) => {
        state.shown.push(`error ${message} ${detail}`);
        return Promise.resolve(undefined);
      },
      showModal: (icon, message, detail) => {
        state.shown.push(`${icon} ${message} ${detail}`);
        return Promise.resolve(undefined);
      },
      openExternal: () => Promise.resolve(undefined),
      revealLog: () => undefined,
    },
    progress: {
      showProgress: (title, until, cancel) => {
        state.cancels.push(cancel);
        state.order.push(`progress shown ${title}`);
        void until.then(() => {
          state.order.push('progress closed');
        });
      },
      setTimer: (milliseconds, callback) => {
        state.timers.push({milliseconds, callback});
        return () => undefined;
      },
      translate: template => template,
    },
    bridge: {
      readConfiguration: async (
        target,
        containerId,
        onEvent,
        cancellation,
        onStdin,
        includeMerged,
      ) => {
        state.mergedReads.push(includeMerged);
        state.targets.push(target);
        state.calls.push(`readConfiguration ${target.workspaceFolder}`);
        const hold = state.waitOnRead;
        state.waitOnRead = Promise.resolve();
        await hold;
        return state.readQueue.shift() ?? state.read;
      },
    },
    problematic: {
      manifest: {
        environment: {},
        download: () => {
          state.calls.push('downloadManifest');
          return Promise.resolve(state.manifest);
        },
        kept: () => undefined,
        keep: () => undefined,
        now: () => 0,
        setTimer: () => () => undefined,
        translate: template => template,
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
      },
      warn: (message, detail, learnMore, cancel) => {
        state.calls.push(
          `warn ${message}|${detail}|${learnMore ?? 'no Learn More'}|${cancel}`,
        );
        return Promise.resolve(state.warnAnswer);
      },
      openExternal: address => {
        state.calls.push(`openExternal ${address}`);
        return Promise.resolve(undefined);
      },
    },
    shutdown: {
      leave: () => {
        state.left += 1;
        state.order.push('leave');
        return Promise.resolve();
      },
      handOver: payload => {
        state.handedOver.push(payload);
        state.order.push('handOver');
        return Promise.resolve();
      },
      releaseHandOver: () => {
        state.released += 1;
        return Promise.resolve();
      },
    },
    opener: {
      executeCommand: (command, ...parameters) => {
        state.commands.push({command, parameters});
        queueMicrotask(() => {
          state.order.push('open');
        });
        return state.rejects === undefined
          ? Promise.resolve(undefined)
          : Promise.reject(new Error(state.rejects));
      },
      addressOf: parts => parts,
    },
    handOverChosen: (folder, configFile) =>
      handOverChosen(ports, folder, configFile),
    hostRoute: () => {
      state.calls.push('hostRoute');
      const outer = decodeAuthority('ssh-remote+devbox');
      if (state.route.kind === 'refused') {
        return Promise.resolve(state.route);
      }
      if ('malformed' in outer) {
        throw new Error('the outer authority of the rows is well formed');
      }
      return Promise.resolve({
        kind: 'routed',
        outer,
        host: {
          alias: 'devbox',
          gnupg: unusedSshGnupg(),
          shutdown: {send: () => Promise.resolve()},
          engineFor: () => {
            throw new Error('the rows of the reopen do not run git');
          },
          pathExists: () => Promise.resolve(true),
          dockerConfiguration: () => Promise.resolve(undefined),
          cliFor: () => {
            throw new Error('the rows of the reopen do not run the CLI');
          },
          cliPorts: {
            spawn: () => {
              throw new Error(
                'the rows of the reopen do not start a program on the host',
              );
            },
            killGroup: () => undefined,
          },
          volumeBridgeFor: () => {
            throw new Error(
              "the rows of the reopen do not use the host's volumeBridgeFor",
            );
          },
          standIn: () => {
            throw new Error(
              "the rows of the reopen do not use the host's standIn",
            );
          },
          exploreStorage: () => {
            throw new Error(
              "the rows of the reopen do not use the host's exploreStorage",
            );
          },
          buildContext: () => {
            throw new Error(
              "the rows of the reopen do not use the host's buildContext",
            );
          },
        },
        ports: portsCheckingOn('host engine'),
      });
    },
    distroRefusal: folder => {
      state.distroLookups.push(folder);
      return Promise.resolve(state.distroRefusal);
    },
    distroRoute: () => {
      state.calls.push('distroRoute');
      return Promise.resolve(
        state.route.kind === 'refused'
          ? state.route
          : {kind: 'routed', ports: portsCheckingOn('distro engine')},
      );
    },
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  /** The ports of a routed host, whose first check is recorded as `name` before it runs. */
  function portsCheckingOn(name: string): ReopenPorts {
    return {
      ...ports,
      engine: {
        ...ports.engine,
        firstCheck: (...parameters) => {
          state.calls.push(name);
          return ports.engine.firstCheck(...parameters);
        },
      },
    };
  }
  return {ports, sink};
}

/** The messages a sink saw, with their levels. */
export function linesOf(sink: MemorySink): string[] {
  return sink.lines.map(line => `${line.level}: ${line.message}`);
}

/**
 * Whether a hand-over was made and how many times it was taken back, for `command` over a state from `fresh` whose reload is
 * refused, and then over one whose reload goes through.
 */
export async function releasedByReload(
  command: (state: Setup) => Promise<void>,
  fresh: () => Setup = setup,
): Promise<Array<[boolean, number]>> {
  const seen: Array<[boolean, number]> = [];
  for (const rejects of ['refused', undefined]) {
    const state = fresh();
    state.rejects = rejects;
    await command(state);
    seen.push([state.handedOver.length > 0, state.released]);
  }
  return seen;
}

/** The window's own authority: a dev container window of `hostPath`. */
export function containerAuthority(hostPath: string): string {
  return `dev-container+${devContainerPayloadOf({
    kind: 'folder',
    hostPath,
    localDocker: false,
    configFile: {
      $mid: 1,
      fsPath: `${hostPath}/.devcontainer/devcontainer.json`,
      path: `${hostPath}/.devcontainer/devcontainer.json`,
      scheme: 'file',
    },
  })}`;
}

/** The dev container target the first command of the setup opened. */
export function reloadTargetOf(
  state: Setup,
): ReturnType<typeof devContainerTargetOf> {
  const {authority} = state.commands[0]?.parameters[0] as {authority: string};
  return devContainerTargetOf(authority.slice('dev-container+'.length));
}
