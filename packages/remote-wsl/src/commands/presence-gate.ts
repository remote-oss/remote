/**
 * @fileoverview The gate of the commands that open a WSL window: on a Windows machine each run first asks whether WSL
 * is there, and without it shows the error that offers the install and the page about it, instead of running the
 * command. Nothing is kept between runs: every run asks again.
 */

import type {CommandHandler} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import type {InstallWslOutcome} from 'lib-wsl';

/** What the gate needs of the machine and the editor. */
export interface PresenceGatePorts {
  /** Whether the commands are gated at all: on a Windows desktop only. */
  gated: boolean;
  /** The machine's WSL presence. */
  presence(
    cancellation: AbortSignal,
  ): PromiseLike<{readonly kind: 'absent' | 'noDistro' | 'present'}>;
  /** How long a run waits for the presence, in milliseconds. */
  boundMilliseconds: number;
  /** Calls `callback` once after `milliseconds`; the function it returns stops it. */
  startTimer(milliseconds: number, callback: () => void): () => void;
  /** Shows the error with `buttons`, in order; the button that was pressed, or none. */
  showError(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** The texts, in the user's language. */
  texts: {notDetected: string; installNow: string; documentation: string};
  /** Opens the page about installing WSL in the external browser. */
  openDocumentation(): PromiseLike<unknown>;
  /** Starts the elevated install. */
  install(cancellation: AbortSignal): Promise<InstallWslOutcome>;
  /** Ends the install's start when the window closes. */
  cancellation: AbortSignal;
  logger: Logger;
}

/** What the pressed button does. */
async function pressed(
  button: string | undefined,
  ports: PresenceGatePorts,
): Promise<void> {
  const {texts, logger} = ports;
  if (button === texts.documentation) {
    await ports.openDocumentation();
    return;
  }
  if (button !== texts.installNow) {
    return;
  }
  const outcome = await ports.install(ports.cancellation);
  if (outcome.kind === 'failed') {
    logger.info(`the WSL install did not start: ${outcome.detail}`);
  } else if (outcome.status !== 0) {
    logger.info(
      `the WSL install was not started: PowerShell ended with ${String(outcome.status)}`,
    );
  }
}

/**
 * Whether WSL is absent: a run that gets no answer within the bound writes one line and counts as present, so that a
 * slow `wsl.exe` never shows the error.
 */
function absent(ports: PresenceGatePorts): Promise<boolean> {
  const controller = new AbortController();
  return new Promise<boolean>(settle => {
    const stop = ports.startTimer(ports.boundMilliseconds, () => {
      controller.abort();
      ports.logger.info(
        `the WSL presence check gave no answer within ${String(ports.boundMilliseconds)} ms`,
      );
      settle(false);
    });
    Promise.resolve()
      .then(() => ports.presence(controller.signal))
      .then(
        result => {
          if (!controller.signal.aborted) {
            stop();
            settle(result.kind === 'absent');
          }
        },
        () => {
          stop();
          settle(false);
        },
      );
  });
}

/** `handler`, behind the presence check, where `ports.gated` says so. */
export function gatedByPresence(
  handler: CommandHandler,
  ports: PresenceGatePorts,
): CommandHandler {
  return {
    ...handler,
    execute: async (...commandArguments: unknown[]) => {
      if (!ports.gated || !(await absent(ports))) {
        return handler.execute(...commandArguments);
      }
      const {texts} = ports;
      void Promise.resolve(
        ports.showError(texts.notDetected, [
          texts.documentation,
          texts.installNow,
        ]),
      )
        .then(button => pressed(button, ports))
        .catch((caught: unknown) => {
          ports.logger.info(
            `the WSL error's button failed: ${caught instanceof Error ? caught.message : String(caught)}`,
          );
        });
      return undefined;
    },
  };
}

/** The commands that open a WSL window, each of which needs WSL to be there. */
export const GATED_COMMANDS = [
  'connect',
  'remoteWslConnectInNewWindow',
  'connectUsingDistro',
  'connectUsingDistroInNewWindow',
  'openFolder',
  'reopenInWSL',
] as const;

/** `handlers` with each of the gated commands behind the presence check. */
export function withPresenceGate<
  Handlers extends Readonly<Record<string, CommandHandler>>,
>(handlers: Handlers, ports: PresenceGatePorts): Handlers {
  const result: Record<string, CommandHandler> = {...handlers};
  for (const name of GATED_COMMANDS) {
    const handler = result[name];
    if (handler !== undefined) {
      result[name] = gatedByPresence(handler, ports);
    }
  }
  return result as Handlers;
}
