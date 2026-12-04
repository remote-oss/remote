/**
 * @fileoverview The settings of a merged configuration's `customizations.vscode` layers, and the one rule that merges
 * them: each key replaced whole by a later layer's value, except the Copilot instructions, whose entries every layer
 * adds to.
 */

import {isRecord} from '../extensions/extension-list.ts';

/** The setting whose array entries the layers add to, where every other array is replaced by a later layer's. */
export const COPILOT_INSTRUCTIONS =
  'github.copilot.chat.codeGeneration.instructions';

/** The `settings` of each `customizations.vscode` layer, in the merged order; a value that isn't an object is skipped. */
export function layerSettings(
  merged: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const customizations = merged.customizations;
  const layers = isRecord(customizations) ? customizations.vscode : undefined;
  if (!Array.isArray(layers)) {
    return [];
  }
  return layers.flatMap(layer =>
    isRecord(layer) && isRecord(layer.settings) ? [layer.settings] : [],
  );
}

/**
 * The layers' settings merged in their order: each key takes the value of the last layer that sets it, whole, whatever
 * its type, except the Copilot instructions, whose entries every layer adds to. The result is built from its entries,
 * so every key of the configuration stays a plain key.
 */
export function layeredSettings(
  layers: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown> {
  const values = new Map<string, unknown>();
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      const earlier = values.get(key);
      values.set(
        key,
        key === COPILOT_INSTRUCTIONS &&
          Array.isArray(earlier) &&
          Array.isArray(value)
          ? [...(earlier as unknown[]), ...(value as unknown[])]
          : value,
      );
    }
  }
  return Object.fromEntries(values);
}
