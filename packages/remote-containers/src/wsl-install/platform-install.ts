/**
 * @fileoverview Install Docker in WSL on a Windows with no WSL: the elevated install of the WSL platform, started at
 * once with no question, its notification, the attempt to open a terminal beside it, and the reboot dialog that ends the
 * command, because the machine must restart before WSL runs.
 */

import {type ProgramEnvironment, systemProgramPath} from 'lib-host';
import {type InstallWslOutcome} from 'lib-wsl';
import type {Logger} from 'lib-log';
import {
  type RecheckOutcome,
  recheckAfterPlatformInstall,
  type WslChecksPorts,
} from './after-install.ts';

/** The English templates of the install of the platform, by their string ids. */
const PLATFORM_INSTALL_TEMPLATES = {
  S208: 'Installing WSL.',
  S274: 'Please reboot your machine to finalize the WSL setup.',
} as const;

/** A program and its arguments: the program comes first. */
export type Argv = readonly [string, ...string[]];

/** How a program that ran in the command's terminal ended. */
export type TerminalOutcome =
  | {readonly kind: 'exited'; readonly status: number | undefined}
  | {readonly kind: 'cancelled'};

/** What the install of the platform runs and shows. */
export interface PlatformInstallPorts extends Pick<
  WslChecksPorts,
  'inventory' | 'progress' | 'translate'
> {
  logger: Logger;
  /** The environment of this process, which names the system folder of the `wsl.exe` the terminal runs. */
  environment: ProgramEnvironment;
  /** Runs the elevated `wsl.exe --install`, which ends when the elevated process does. */
  installElevated(cancellation: AbortSignal): Promise<InstallWslOutcome>;
  /**
   * Runs `argv` in a terminal of the editor, which asks for the trust of the folder first when it has none; it resolves
   * when the program ends.
   */
  terminal(argv: Argv, cancellation: AbortSignal): Promise<TerminalOutcome>;
  /** Shows `message` in a modal dialog with the one button OK, and resolves when it is dismissed. */
  rebootDialog(message: string): Promise<void>;
  /** Keeps that the reboot was asked for. */
  rememberRebootAsked(): void;
}

/** How the install of the platform ended: the reboot was asked for, or the command stops. */
export type PlatformInstallOutcome =
  | {readonly kind: 'rebootAsked'}
  | Exclude<RecheckOutcome, {readonly kind: 'found'}>;

/**
 * Installs the WSL platform and asks for the reboot. The terminal is opened beside the install and its end, or its
 * failure, changes nothing of the install. When WSL cannot be found once the elevated process ended, the command stops
 * with that text.
 */
export async function installPlatform(
  ports: PlatformInstallPorts,
  cancellation: AbortSignal,
): Promise<PlatformInstallOutcome> {
  ports.progress(ports.translate(PLATFORM_INSTALL_TEMPLATES.S208));
  (async () =>
    ports.terminal(
      [systemProgramPath('wsl.exe', ports.environment), '--status'],
      cancellation,
    ))().catch((caught: unknown) => {
    ports.logger.info(
      `install Docker in WSL: the terminal did not open: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  });
  const installed = await ports.installElevated(cancellation);
  ports.logger.info(
    installed.kind === 'exited'
      ? `install Docker in WSL: the elevated install ended with status ${String(installed.status)}`
      : `install Docker in WSL: the elevated install did not start: ${installed.detail}`,
  );
  const found = await recheckAfterPlatformInstall(ports, cancellation);
  if (found.kind !== 'found') {
    return found;
  }
  ports.rememberRebootAsked();
  await ports.rebootDialog(ports.translate(PLATFORM_INSTALL_TEMPLATES.S274));
  return {kind: 'rebootAsked'};
}
