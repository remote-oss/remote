/**
 * @fileoverview The activation of the tunnels extension: the stand-down guard first, then the registration of
 * every command row. Nothing is registered and the channel is not looked up when the package stands down.
 */

import {standDownIfPresent, type StandDownHost} from 'lib-standdown';
import type {CommandRow} from './commands.ts';
import type {LogChannel} from './output.ts';

/** How the activation ended: the package stands down, or it serves, with the end of what it registered. */
export type TunnelsActivation =
  {kind: 'standing'} | {kind: 'serving'; dispose: () => void};

/** Everything the activation needs from its surroundings. */
export interface TunnelsActivationInputs {
  /** The id of the extension the package stands down for. */
  standsDownFor: string;
  /** The context key that hides the package's menu entries while it stands down. */
  standingDownKey: string;
  /** The coexistence warning and its button, in the user's language. */
  standDownTexts: {warning: string; button: string};
  standDown: StandDownHost;
  /** The package's command rows, registered in order when it serves. */
  rows: readonly CommandRow[];
  /** Registers a row; the result undoes it. */
  register: (row: CommandRow) => {dispose(): unknown};
  /** The package's output channel by name; activation does not call it. */
  channel: () => LogChannel;
}

/** Runs the activation. On `standing` nothing is registered. */
export async function activateTunnels(
  inputs: TunnelsActivationInputs,
): Promise<TunnelsActivation> {
  const outcome = await standDownIfPresent(inputs.standDown, {
    standsDownFor: inputs.standsDownFor,
    standingDownKey: inputs.standingDownKey,
    warning: inputs.standDownTexts.warning,
    button: inputs.standDownTexts.button,
  });
  if (outcome === 'standing') {
    return {kind: 'standing'};
  }
  const registrations = inputs.rows.map(commandRow =>
    inputs.register(commandRow),
  );
  return {
    kind: 'serving',
    dispose: () => {
      for (const registration of registrations) {
        registration.dispose();
      }
    },
  };
}
