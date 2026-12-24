/**
 * @fileoverview The connect of a `wsl` window: from a decoded `wsl` target to a connection or a failure. Each
 * step that reaches WSL, the server or the proxy is a port, so that the order of the steps and their branches are
 * decided here alone.
 */

import {
  barPositionOf,
  type ConnectInput,
  type ConnectPhase,
  type Connected,
  distroLink,
  type Failed,
  type PhaseName,
  type WslTarget,
} from 'lib-authority';
import {
  type DistroRow,
  type DistrosResult,
  type MatchResult,
  matchDistro,
} from 'lib-wsl';
import {developmentBuildCheck} from '../server/development-build-check.ts';
import {UNKNOWN_DISTRO} from '../strings.ts';

/** A distro the match found: its registered spelling, its WSL version and whether it is the default. */
export type MatchedDistro = Extract<MatchResult, {kind: 'match'}>;

/** What a proxy gives a window it connects through. */
export interface ProxyReady {
  kind: 'ready';
  /** The Windows `127.0.0.1` port the resolved address names. */
  port: number;
  /** The token the window connects with, the helper's own. */
  connectionToken: string;
  /** Whether one relay of the helper reaches its server now: the helper answers `/version` itself, also for a dead one. */
  reachesServer: () => Promise<boolean>;
  /** Ends this window's lease. */
  release: () => void;
}

/** What the connect asks of the proxy helper's client. */
export interface ProxyPort {
  /** Joins the helper this product and distro already have, never starting one. */
  rejoin(request: {
    distro: string;
    product: string;
    commit: string;
    cancellation: AbortSignal;
  }): Promise<ProxyReady | {kind: 'none'}>;
  /** Joins the helper or starts one for the started server. */
  ownOrJoin(request: {
    distro: string;
    product: string;
    serverPort: number;
    connectionToken: string;
    serverProcessId: number;
    serverNode: string;
    commit: string;
    cancellation: AbortSignal;
  }): Promise<
    ProxyReady | {kind: 'proxyFailed'; reason: string} | {kind: 'cancelled'}
  >;
}

/** A server that is in the distro and can start: where it is, and whether it was there before this connect. */
export interface ServerReady {
  /** The installed server's folder in the distro. */
  installFolder: string;
  /** Whether the start passes the licence switch. */
  acceptanceFlag: boolean;
  /** Whether the server was installed before this connect, which sets the bar's position at the start. */
  installedBefore: boolean;
}

/** A started server: its port in the distro, its process and its token. */
interface ServerStarted {
  port: number;
  processId: number;
  /** A secret: it must not reach a log. */
  connectionToken: string;
}

/** A connect this extension host holds for a distro, which a reconnect returns while its proxy reaches its server. */
export interface HeldSession {
  connected: Connected;
  /** The session's lease on the proxy: `/version` is asked on its port, and its probe proves the server. */
  proxy: ProxyReady;
}

/** What the connect runs and reads. */
export interface ConnectEnginePorts {
  /** Whether this extension host runs on Windows, where the local route is. */
  onWindows: boolean;
  /** The editor's `applicationName`: with the distro, the proxy's key. */
  product: string;
  /** The editor's commit, which a proxy's `/version` must answer; a build from sources has none. */
  commit: string | undefined;
  /** The sessions of this extension host by the distro as the authority writes it; a reload starts with none. */
  sessions: Map<string, HeldSession>;
  /** Whether the proxy on `port` answers `/version` with the client's commit within 1 s. */
  versionAnswers(port: number, cancellation: AbortSignal): Promise<boolean>;
  distros(cancellation: AbortSignal): Promise<DistrosResult>;
  /** Registers the label formatters of the listed distros. */
  registerLabels: (rows: readonly DistroRow[]) => void;
  /** Shows STR:S053 for the name as written, its value neutralised by the port. */
  unknownDistro(asTyped: string): void;
  proxy: ProxyPort;
  /** The check of an old Windows build: its failure, or none to go on. */
  oldBuild(
    distro: MatchedDistro,
    cancellation: AbortSignal,
  ): Promise<Failed | undefined>;
  /** The host probe through the distro's channel, which also starts a stopped distro. */
  probe(
    distro: MatchedDistro,
    cancellation: AbortSignal,
  ): Promise<{kind: 'probed'} | Failed>;
  /** Puts the server in the distro, and reports its own phases through `phase`. */
  ensureServer(
    distro: MatchedDistro,
    cancellation: AbortSignal,
  ): Promise<({kind: 'ready'} & ServerReady) | Failed>;
  /** Starts the server, under the silence watchdog. */
  start(
    distro: MatchedDistro,
    ready: ServerReady,
    cancellation: AbortSignal,
  ): Promise<({kind: 'started'} & ServerStarted) | Failed>;
  /** Whether `<installFolder>/node` is an executable in the distro. */
  nodeExecutable(
    distro: MatchedDistro,
    installFolder: string,
    cancellation: AbortSignal,
  ): Promise<boolean>;
  /** Takes the environment the shell hand-over left for this distro and workspace, or none. */
  takeEnvironment(
    distro: MatchedDistro,
    workspace: string | undefined,
    cancellation: AbortSignal,
  ): Promise<Readonly<Record<string, string>> | undefined>;
  phase(phase: ConnectPhase): void;
  log(line: string): void;
  /** Writes `line` to the log the first time the window asks for it, and never again. */
  logOnce(line: string): void;
}

/** The log's note, once a window, that a connect off Windows found no WSL: the platform has none. */
export const NOT_WINDOWS_LINE =
  'WSL is not installed: the platform is not Windows';

/** A failure the connect gives of its own: never retried by core, with no hints. */
export function engineFailure(
  kind: string,
  options: {
    text?: string;
    silent?: boolean;
    userAlreadyNotified?: boolean;
  } = {},
): Failed {
  return {
    kind,
    ...(options.text === undefined ? {} : {reason: {text: options.text}}),
    retryable: false,
    silent: options.silent ?? false,
    userAlreadyNotified: options.userAlreadyNotified ?? false,
    hints: [],
    diagnostics: [],
  };
}

/** Whether a step gave a failure. */
function failed(outcome: object): outcome is Failed {
  return 'retryable' in outcome;
}

/** The title of a connect's progress: the registered name is a link that shows the WSL log. */
export function progressTitleOf(registered: string): string {
  return `Starting VS Code in WSL (${distroLink(registered)})`;
}

/**
 * The phase `name` of a connect under the progress title `progressTitle`, with the bar's position for it; the distro's
 * start has none, so its bar is indefinite. `installedBefore` says which of the two start positions applies.
 */
export function phaseOf(
  name: PhaseName,
  progressTitle: string,
  installedBefore: boolean,
  percent?: number,
): ConnectPhase {
  const barPosition = barPositionOf(
    percent === undefined ? {name} : {name, percent},
    installedBefore,
  );
  return {
    name,
    progressTitle,
    ...(percent === undefined ? {} : {percent}),
    ...(barPosition === undefined ? {} : {barPosition}),
  };
}

/** The connection of a proxy, with the environment the window's extension host gets. */
function connectedOf(
  ready: ProxyReady,
  extensionHostEnv: Readonly<Record<string, string>> | undefined,
): Connected {
  return {
    address: {host: '127.0.0.1', port: ready.port},
    connectionToken: ready.connectionToken,
    extensionHostEnv: extensionHostEnv ?? {},
    environmentTunnels: [],
    trusted: false,
  };
}

/** The connect, run once per resolve. */
export async function connectWsl(
  input: ConnectInput,
  ports: ConnectEnginePorts,
  cancellation: AbortSignal,
): Promise<Connected | Failed> {
  // The host registers this connector for the wsl family alone, so its target is always a wsl one.
  const target = input.target as WslTarget;
  const typed = target.distro;
  if (!ports.onWindows && target.outer === undefined) {
    ports.logOnce(NOT_WINDOWS_LINE);
    return engineFailure('wslMissing', {userAlreadyNotified: true});
  }
  const checked = developmentBuildCheck(ports.commit);
  if (checked.kind === 'refused') {
    return engineFailure('developmentBuild', {text: checked.text});
  }
  const commit = checked.commit;
  const held = ports.sessions.get(typed);
  let droppedSession = false;
  if (held !== undefined) {
    if (
      (await ports.versionAnswers(held.proxy.port, cancellation)) &&
      (await held.proxy.reachesServer())
    ) {
      return held.connected;
    }
    held.proxy.release();
    ports.sessions.delete(typed);
    droppedSession = true;
    ports.log(`the session of ${typed} no longer answers, so it was dropped`);
  }
  const listed = await ports.distros(cancellation);
  if (listed.kind === 'failed' && listed.failure.kind === 'wslMissing') {
    return engineFailure('wslMissing');
  }
  if (listed.kind === 'rows') {
    ports.registerLabels(listed.rows);
  }
  const matched =
    listed.kind === 'rows'
      ? matchDistro(listed.rows, typed)
      : ({kind: 'distroUnknown', asTyped: typed} as const);
  if (matched.kind !== 'match') {
    const text = UNKNOWN_DISTRO.replace('{0}', typed);
    if (droppedSession) {
      // A distro removed under a held session: core's own "Cannot reconnect" shows, and its reload reaches the notice.
      return engineFailure('distroUnknown', {text});
    }
    ports.unknownDistro(typed);
    return engineFailure('distroUnknown', {text, userAlreadyNotified: true});
  }
  const registered = matched.registeredName;
  const rejoined = await ports.proxy.rejoin({
    distro: registered,
    product: ports.product,
    commit,
    cancellation,
  });
  if (rejoined.kind === 'ready') {
    ports.phase(phaseOf('downloadingLocally', progressTitleOf(registered), false));
    await new Promise<void>(resolve => setTimeout(resolve, 3000));
    const connected = connectedOf(
      rejoined,
      await ports.takeEnvironment(matched, input.windowWorkspace, cancellation),
    );
    ports.sessions.set(typed, {connected, proxy: rejoined});
    return connected;
  }
  const oldBuild = await ports.oldBuild(matched, cancellation);
  if (oldBuild !== undefined) {
    return oldBuild;
  }
  const progressTitle = progressTitleOf(registered);
  ports.phase(phaseOf('startingSubsystem', progressTitle, false));
  const probed = await ports.probe(matched, cancellation);
  if (failed(probed)) {
    return probed;
  }
  const ready = await ports.ensureServer(matched, cancellation);
  if (failed(ready)) {
    return ready;
  }
  ports.phase(phaseOf('startingServer', progressTitle, ready.installedBefore));
  const started = await ports.start(matched, ready, cancellation);
  if (failed(started)) {
    return started;
  }
  const serverNode = `${ready.installFolder}/node`;
  if (
    !(await ports.nodeExecutable(matched, ready.installFolder, cancellation))
  ) {
    return engineFailure('serverNodeMissing');
  }
  const proxied = await ports.proxy.ownOrJoin({
    distro: registered,
    product: ports.product,
    serverPort: started.port,
    connectionToken: started.connectionToken,
    serverProcessId: started.processId,
    serverNode,
    commit,
    cancellation,
  });
  if (proxied.kind === 'cancelled') {
    return engineFailure('cancelled', {silent: true});
  }
  if (proxied.kind === 'proxyFailed') {
    ports.log(`the proxy did not start: ${proxied.reason}`);
    return engineFailure('proxyFailed');
  }
  const connected = connectedOf(
    proxied,
    await ports.takeEnvironment(matched, input.windowWorkspace, cancellation),
  );
  ports.sessions.set(typed, {connected, proxy: proxied});
  return connected;
}
