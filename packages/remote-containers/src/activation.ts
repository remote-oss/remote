/**
 * @fileoverview The activation of Dev Containers: the stand-down guard first, then the log channel, then the
 * proposed-API setup, and only then the commands the package registers. Nothing is opened or registered when the
 * package stands down.
 */

import {logLevelOf} from './logging/log-level.ts';
import type {SetupPorts, SetupRun} from 'lib-authority';
import {runSetup} from 'lib-authority';
import {
  type CommandEntry,
  type CommandHandler,
  type CommandHost,
  registerCommands,
} from 'lib-identifiers';
import {
  createChannelSink,
  createLogger,
  type EditorLogPort,
  type Logger,
  type Sink,
} from 'lib-log';
import {standDownIfPresent, type StandDownHost} from 'lib-standdown';
import type {PreflightDependencies} from './engine/preflight.ts';
import type {QuestionMode} from './engine/ssh-questions.ts';
import type {TrustPort} from './trust/trust-gate.ts';

/** The part of the package's identifier table that activation uses. */
export interface ContainersTable<
  Commands extends Readonly<Record<string, CommandEntry>>,
> {
  readonly commands: Commands;
  readonly standDown: {
    readonly standsDownFor: string;
    readonly contextKey: string;
  };
}

/** What the version line of the log names. */
interface BannerFacts {
  displayName: string;
  extensionVersion: string;
  /** The editor's application name, its version and its commit. */
  editorName: string;
  editorVersion: string;
  editorCommit: string;
}

/** What a serving window offers the code that registers in it. */
interface ServedWindow {
  readonly logger: Logger;
  /**
   * The checks of the Docker CLI, over the window's log, for an operation started in `mode`: it decides whether the
   * questions an SSH endpoint asks may open a box.
   */
  preflightIn(mode: QuestionMode): PreflightDependencies;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer: PreflightDependencies['setTimer'];
  /** The proposals the activation's probe found missing, as the setup's decision names them. */
  readonly missing: readonly string[];
  /** What the open commands read and ask of the editor's workspace trust; activation never calls it. */
  readonly trust: TrustPort;
  /** Runs the setup again after a use that needs a proposal failed; it never stores a success it did not probe. */
  setupAgain(): Promise<SetupRun>;
}

/** Everything activation needs from its surroundings. */
export interface ContainersActivationInputs<
  Commands extends Readonly<Record<string, CommandEntry>>,
  Deferred extends Readonly<Record<string, CommandEntry>>,
> {
  /** The package's identifier table without its deferred commands. */
  table: ContainersTable<Commands>;
  /** The commands that are not registered at activation, but by `registerDeferred` once the window asks for them. */
  deferred: Deferred;
  /** The coexistence warning and its button, in the user's language. */
  standDownTexts: {warning: string; button: string};
  standDown: StandDownHost;
  commands: CommandHost;
  channels: Pick<EditorLogPort, 'createOutputChannel'>;
  /** A second sink for the log's lines, which get it after they are masked, as the channel's do. */
  alsoLogTo: Sink;
  clock: () => number;
  /** The value of `dev.containers.logLevel` now, read for every line. */
  logLevelSetting(): unknown;
  banner: BannerFacts;
  /** The surroundings of the Docker CLI checks, made once the log is open. */
  preflight(logger: Logger, mode: QuestionMode): PreflightDependencies;
  /** The editor's workspace trust, which the open commands ask. */
  trust: TrustPort;
  /** The ports of the proposed-API setup, made once the log is open; `logFailure` writes to it. */
  gate(logFailure: (message: string) => void): SetupPorts;
  /** The handler of every command of the table, made once the window serves. */
  handlers(
    served: ServedWindow,
  ): Readonly<Record<keyof Commands | keyof Deferred, CommandHandler>>;
}

/** How activation ended: the package stands down, or it serves with the end of what it opened. */
export type ContainersActivation =
  | {kind: 'standing'}
  | {
      kind: 'serving';
      served: ServedWindow;
      setup: SetupRun['interaction'];
      /** Registers the deferred command, the first time it is called; later calls register nothing. */
      registerDeferred(): void;
      dispose(): void;
    };

/** The name of the log channel. */
const CHANNEL_NAME = 'Dev Containers';

/**
 * Runs the activation. On `standing` nothing has been opened or registered. On `serving` the log channel is open and
 * the commands are registered whatever the setup found; `dispose` undoes both. A failing setup or registration
 * closes the channel and fails the activation.
 */
export async function activateContainers<
  Commands extends Readonly<Record<string, CommandEntry>>,
  Deferred extends Readonly<Record<string, CommandEntry>>,
>(
  inputs: ContainersActivationInputs<Commands, Deferred>,
): Promise<ContainersActivation> {
  const {table, banner} = inputs;
  const outcome = await standDownIfPresent(inputs.standDown, {
    ...inputs.standDownTexts,
    standsDownFor: table.standDown.standsDownFor,
    standingDownKey: table.standDown.contextKey,
  });
  if (outcome === 'standing') {
    return {kind: 'standing'};
  }
  const sink = createChannelSink(inputs.channels, CHANNEL_NAME);
  const logger = createLogger(
    {
      write: line => {
        sink.write(line);
        inputs.alsoLogTo.write(line);
      },
    },
    {
      minimumLevel: () => logLevelOf(inputs.logLevelSetting()),
      clock: inputs.clock,
    },
  );
  logger.info(
    `${banner.displayName} ${banner.extensionVersion} in ${banner.editorName} ${banner.editorVersion} (${banner.editorCommit}).`,
  );
  logger.info('Initializing configuration support...');
  logger.info('Internal initialization of dev container support package...');
  try {
    const ports = inputs.gate(message => {
      logger.error(message);
    });
    const setup = await runSetup(ports, true);
    const missing = setup.decision.missing;
    if (missing.length > 0) {
      logger.info(`Missing proposed APIs: ${missing.join(', ')}`);
    }
    const preflights = new Map<QuestionMode, PreflightDependencies>();
    function preflightIn(mode: QuestionMode): PreflightDependencies {
      const known = preflights.get(mode);
      if (known !== undefined) {
        return known;
      }
      const made = inputs.preflight(logger, mode);
      preflights.set(mode, made);
      return made;
    }
    // The log is open, so the surroundings of background work are made now; those of the other modes when asked for.
    const timing = preflightIn('automatic');
    const served: ServedWindow = {
      logger,
      preflightIn,
      setTimer: (milliseconds, callback) =>
        timing.setTimer(milliseconds, callback),
      missing,
      trust: inputs.trust,
      setupAgain: () => runSetup(ports, false),
    };
    const handlers = inputs.handlers(served);
    const registrations = [
      registerCommands(inputs.commands, outcome, table.commands, handlers),
    ];
    return {
      kind: 'serving',
      served,
      setup: setup.interaction,
      registerDeferred: () => {
        if (registrations.length === 1) {
          registrations.push(
            registerCommands(
              inputs.commands,
              outcome,
              inputs.deferred,
              handlers,
            ),
          );
        }
      },
      dispose: () => {
        registrations.forEach(registration => {
          registration.dispose();
        });
        sink.dispose();
      },
    };
  } catch (caught) {
    sink.dispose();
    throw caught;
  }
}
