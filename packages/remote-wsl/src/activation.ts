/**
 * @fileoverview The activation of WSL in a desktop or browser window: the stand-down guard first, then the
 * registration of every command. WSL is not queried at activation. Nothing is registered when the package stands
 * down.
 */

import {
  type CommandEntry,
  type CommandHandler,
  type CommandHost,
  registerCommands,
} from 'lib-identifiers';
import {standDownIfPresent, type StandDownHost} from 'lib-standdown';

/** The part of the package's identifier table that activation uses. */
interface WslTable<Commands extends Readonly<Record<string, CommandEntry>>> {
  readonly commands: Commands;
  readonly runtimeCommandIds: readonly string[];
  readonly standDown: {
    readonly standsDownFor: string;
    readonly contextKey: string;
  };
}

/** Everything activation needs from its surroundings. */
export interface WslActivationInputs<
  Commands extends Readonly<Record<string, CommandEntry>>,
> {
  table: WslTable<Commands>;
  /** The coexistence warning and its button, in the user's language. */
  standDownTexts: {warning: string; button: string};
  standDown: StandDownHost;
  commands: CommandHost;
  handlers: {readonly [Name in keyof Commands]: CommandHandler};
  /** The handler of each runtime command, which no menu or palette shows, by its id. */
  runtimeHandler: (commandId: string) => CommandHandler;
}

/** How activation ended: the package stands down, or it serves, with the end of what it registered. */
export type WslActivation =
  {kind: 'standing'} | {kind: 'serving'; dispose: () => void};

/** The entry under which a runtime command is registered: silent, and in no palette. */
function runtimeEntry(commandId: string): CommandEntry {
  return {id: commandId, title: commandId, palette: false, policy: 'silent'};
}

/** Runs the activation. On `standing` nothing is registered. */
export async function activateWsl<
  Commands extends Readonly<Record<string, CommandEntry>>,
>(inputs: WslActivationInputs<Commands>): Promise<WslActivation> {
  const {table} = inputs;
  const request = {
    standsDownFor: table.standDown.standsDownFor,
    standingDownKey: table.standDown.contextKey,
    warning: inputs.standDownTexts.warning,
    button: inputs.standDownTexts.button,
  };
  const outcome = await standDownIfPresent(inputs.standDown, request);
  if (outcome !== 'serving') {
    return {kind: 'standing'};
  }
  const registration = registerCommands(
    inputs.commands,
    outcome,
    table.commands,
    inputs.handlers,
  );
  const runtimeIds = table.runtimeCommandIds;
  const runtimeRegistration = registerCommands(
    inputs.commands,
    outcome,
    Object.fromEntries(runtimeIds.map(each => [each, runtimeEntry(each)])),
    Object.fromEntries(
      runtimeIds.map(each => [each, inputs.runtimeHandler(each)]),
    ),
  );
  return {
    kind: 'serving',
    dispose: () => {
      registration.dispose();
      runtimeRegistration.dispose();
    },
  };
}
