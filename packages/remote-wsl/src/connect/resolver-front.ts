/**
 * @fileoverview The `wsl` resolver's front: the connector the resolver host calls, the stage texts of its progress,
 * and the presenter of a failure that is neither handled nor silent.
 */
import type {
  ConnectInput,
  ConnectPhase,
  Connected,
  Connector,
  Failed,
  FailurePresenter,
} from 'lib-authority';
import {
  startFailureText,
  type StartFailureKind,
} from '../failure/start-failure-text.ts';
import {
  CHECK_WSL_TERMINAL,
  DOWNLOADING_PERCENT,
  DOWNLOADING_SERVER,
  SERVER_CLOSED_UNEXPECTEDLY,
  STARTING_SUBSYSTEM,
  UNPACKING_PERCENT,
  UNPACKING_SERVER,
} from '../strings.ts';
import {type ConnectEnginePorts, connectWsl} from './connect-engine.ts';

/** Translates an English text of the extension, filling its `{n}` places. */
export type Translate = (text: string, ...values: string[]) => string;

/** The stage text of `phase`, after the title and ": "; empty for a stage whose title shows alone. */
export function wslStageTextOf(
  phase: ConnectPhase,
  translate: Translate,
): string {
  const percent = String(Math.round(phase.percent ?? 0));
  switch (phase.name) {
    case 'startingSubsystem':
      return translate(STARTING_SUBSYSTEM);
    case 'downloadingLocally':
      return translate(DOWNLOADING_SERVER);
    case 'unpackingServer':
      return translate(UNPACKING_SERVER);
    case 'unpackingPercent':
      return translate(UNPACKING_PERCENT, percent);
    case 'downloadingInDistro':
      return translate(DOWNLOADING_PERCENT, percent);
    default:
      return '';
  }
}

/** The kinds whose dialog texts the start-failure table has. */
const START_FAILURE_KINDS: ReadonlySet<string> = new Set<StartFailureKind>([
  'serverStartFailed',
  'serverStartSilent',
  'serverNodeMissing',
  'prerequisiteMissing',
  'proxyFailed',
]);

/** Whether `kind` is one the start-failure table has. */
function isStartFailure(kind: string): kind is StartFailureKind {
  return START_FAILURE_KINDS.has(kind);
}

/** What the presenter shows a dialog with. */
export interface PresenterSurfaces {
  /** Shows a modal error with `message` and `detail`, settled when the user closes it. */
  showModalError(message: string, detail: string): PromiseLike<unknown>;
  translate: Translate;
}

/**
 * The presenter of a failure the host gives it: a modal error with the start-failure table's message, or the failure's
 * own text, or the closed-server message, each with the detail that sends the user to the WSL terminal.
 */
export function wslPresenterOf(surfaces: PresenterSurfaces): FailurePresenter {
  function textsOf(failed: Failed): {message: string; detail: string} {
    if (isStartFailure(failed.kind)) {
      return startFailureText(failed.kind, surfaces.translate);
    }
    const own =
      failed.reason !== undefined && 'text' in failed.reason
        ? failed.reason.text
        : surfaces.translate(SERVER_CLOSED_UNEXPECTEDLY);
    return {message: own, detail: surfaces.translate(CHECK_WSL_TERMINAL)};
  }
  return {
    present: async failed => {
      const {message, detail} = textsOf(failed);
      await surfaces.showModalError(message, detail);
      return 'handled';
    },
    textOf: failed => textsOf(failed).message,
  };
}

/** What the connector makes a connect of. */
export interface ConnectorParts {
  /** The engine's ports for one connect, whose phases go to `phase`, cancelled through `cancellation`. */
  portsOf(
    phase: (phase: ConnectPhase) => void,
    cancellation: AbortSignal,
  ): ConnectEnginePorts;
  /** Shows the WSL log. */
  revealLog(): void;
}

/** The connector of the `wsl` resolver: one engine run per resolve, which `cancel` ends. */
export function wslConnectorOf(parts: ConnectorParts): Connector {
  const listeners = new Set<(phase: ConnectPhase) => void>();
  let running: AbortController | undefined;
  function tell(phase: ConnectPhase): void {
    for (const listener of listeners) {
      listener(phase);
    }
  }
  /** A registration that is never called: a WSL connect has no transport of its own to lose. */
  function noTransport(): () => void {
    return () => undefined;
  }
  return {
    connect: async (input: ConnectInput): Promise<Connected | Failed> => {
      const controller = new AbortController();
      running = controller;
      try {
        return await connectWsl(
          input,
          parts.portsOf(tell, controller.signal),
          controller.signal,
        );
      } finally {
        if (running === controller) {
          running = undefined;
        }
      }
    },
    cancel: () => {
      running?.abort();
    },
    revealDetails: () => {
      parts.revealLog();
    },
    onPhase: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onTransportLost: noTransport,
    onTransportClosed: noTransport,
  };
}
