/**
 * @fileoverview The ports of the WSL connect, made from the extension's runtime: the distro channel under the silence
 * watchdog, the list, the notice of an unknown name, the proxy, the steps in the distro and the environment take.
 */
import type {ConnectPhase} from 'lib-authority';
import type {HostChannel} from 'lib-host';
import {
  createWslHostChannel,
  type DistroInventory,
  type DistroRow,
  type PathMapper,
  type WslRunner,
} from 'lib-wsl';
import type {WslServerSettings} from '../server/server-policy.ts';
import {UNKNOWN_DISTRO} from '../strings.ts';
import {notificationText} from '../text/neutral-text.ts';
import {
  type ConnectEnginePorts,
  type HeldSession,
  type ProxyPort,
} from './connect-engine.ts';
import {takeEnvironment} from './environment-take.ts';
import type {Translate} from './resolver-front.ts';
import {type SetTimer, silenceWatched} from './silence-watchdog.ts';
import {type WslStepsEnvironment, wslStepsOf} from './wsl-steps.ts';

/** How long a held session's proxy has to answer `/version`, in milliseconds. */
export const VERSION_LIMIT_MILLISECONDS = 1000;

/** What the extension's runtime gives the connect. */
export interface WslConnectRuntime extends Omit<
  WslStepsEnvironment,
  'commit' | 'settings' | 'channelOf' | 'phase'
> {
  onWindows: boolean;
  /** The editor's `applicationName`. */
  product: string;
  /** The editor's commit; none for a build from sources. */
  commit: string | undefined;
  runner: WslRunner;
  mapper: PathMapper;
  inventory: Pick<DistroInventory, 'distros'>;
  proxy: ProxyPort;
  /** The answer of `GET /version` on the Windows `port` within `limitMilliseconds`, or none. */
  fetchVersion(
    port: number,
    limitMilliseconds: number,
  ): Promise<string | undefined>;
  /** Shows an error notification with `message` and no button. */
  notifyError(message: string): void;
  /** Registers the label formatters of the listed distros. */
  registerLabels: (rows: readonly DistroRow[]) => void;
  translate: Translate;
  /** The settings of a connect, read when it starts. */
  settings(): WslServerSettings;
  setTimer: SetTimer;
}

/** What the extension host keeps across its connects, for as long as the window runs: a reload starts anew. */
export interface HostMemory {
  sessions: Map<string, HeldSession>;
  /** The log lines written once for the window, already written. */
  logged: Set<string>;
}

/** The ports of one connect: phases go to `phase`, and what the extension host keeps across connects is `memory`. */
export function enginePortsOf(
  runtime: WslConnectRuntime,
  memory: HostMemory,
  phase: (phase: ConnectPhase) => void,
): ConnectEnginePorts {
  const settings = runtime.settings();
  const {logger} = runtime;
  /** Writes `line` to the WSL log. */
  function log(line: string): void {
    logger.info(line);
  }
  /** The channel of the distro `registered`, every run of it under the silence watchdog. */
  function channelOf(registered: string): HostChannel {
    return silenceWatched(
      createWslHostChannel({
        runner: runtime.runner,
        mapper: runtime.mapper,
        distro: registered,
        logLine: log,
      }),
      runtime.setTimer,
    );
  }
  const steps = wslStepsOf({
    ...runtime,
    commit: runtime.commit ?? '',
    settings,
    channelOf,
    phase,
  });
  return {
    onWindows: runtime.onWindows,
    product: runtime.product,
    commit: runtime.commit,
    sessions: memory.sessions,
    versionAnswers: async port =>
      runtime.commit !== undefined &&
      (await runtime.fetchVersion(port, VERSION_LIMIT_MILLISECONDS)) ===
        runtime.commit,
    distros: cancellation =>
      runtime.inventory.distros({includeDockerDesktop: true}, cancellation),
    unknownDistro: asTyped => {
      runtime.notifyError(
        runtime.translate(UNKNOWN_DISTRO, notificationText(asTyped)),
      );
    },
    registerLabels: runtime.registerLabels,
    proxy: runtime.proxy,
    oldBuild: () => Promise.resolve(undefined),
    ...steps,
    takeEnvironment: (distro, workspace, cancellation) =>
      takeEnvironment(
        {
          channel: channelOf(distro.registeredName),
          useShellEnvironment: settings.useShellEnvironment !== false,
          log,
        },
        distro.registeredName,
        workspace,
        cancellation,
      ),
    phase,
    log,
    logOnce: line => {
      if (!memory.logged.has(line)) {
        memory.logged.add(line);
        log(line);
      }
    },
  };
}
