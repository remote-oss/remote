/**
 * @fileoverview The machine settings a merged configuration gives a new container: the Copilot instructions first, then
 * the layers' other settings, then the port attributes, which have a merge rule of their own.
 */

import {isRecord} from '../extensions/extension-list.ts';
import {
  OTHER_PORTS_SETTING,
  PORTS_SETTING,
  portAttributeSettings,
  withoutRequireLocalPort,
} from '../ports/port-attributes.ts';
import {
  COPILOT_INSTRUCTIONS,
  layeredSettings,
  layerSettings,
} from './layer-settings.ts';
import type {MachineSettings} from './machine-settings.ts';

/** The two keys of the port attributes, which come from their own rule rather than from the layers' merge. */
const PORT_KEYS: ReadonlySet<string> = new Set([
  PORTS_SETTING,
  OTHER_PORTS_SETTING,
]);

/**
 * The machine settings of the merged configuration `merged`, in the order the file holds them, as the connect writes
 * them: the port attributes without `requireLocalPort`, which `requireLocalPortSettings` gives for after the forwards.
 */
export function configurationSettings(merged: unknown): MachineSettings {
  if (!isRecord(merged)) {
    return {};
  }
  const layered = Object.entries(layeredSettings(layerSettings(merged)));
  return Object.fromEntries([
    ...layered.filter(([key]) => key === COPILOT_INSTRUCTIONS),
    ...layered.filter(
      ([key]) => key !== COPILOT_INSTRUCTIONS && !PORT_KEYS.has(key),
    ),
    ...Object.entries(withoutRequireLocalPort(portAttributeSettings(merged))),
  ]);
}
