/**
 * @fileoverview The settings of a merged configuration's `customizations.vscode` layers, and the one rule that merges
 * them: objects key by key in the layers' order, any other value replaced by a later layer's, except the Copilot
 * instructions, whose entries every layer adds to.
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
 * `later` over `earlier`: two arrays of a key the layers add to are joined, two objects merge key by key, and any
 * other value is replaced.
 */
function mergedValue(earlier: unknown, later: unknown, adds: boolean): unknown {
  if (adds && Array.isArray(earlier) && Array.isArray(later)) {
    return [...(earlier as unknown[]), ...(later as unknown[])];
  }
  return isRecord(earlier) && isRecord(later)
    ? mergedObjects([earlier, later], () => false)
    : later;
}

/**
 * The objects merged in order, key by key, a key for which `addsTo` holds adding its arrays together. The result is
 * built from its entries, so every key of the configuration stays a plain key.
 */
function mergedObjects(
  objects: ReadonlyArray<Record<string, unknown>>,
  addsTo: (key: string) => boolean,
): Record<string, unknown> {
  const values = new Map<string, unknown>();
  for (const object of objects) {
    for (const [key, value] of Object.entries(object)) {
      values.set(
        key,
        values.has(key)
          ? mergedValue(values.get(key), value, addsTo(key))
          : value,
      );
    }
  }
  return Object.fromEntries(values);
}

/** The layers' settings merged in their order: the Copilot instructions of every layer, everything else by the rule. */
export function layeredSettings(
  layers: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown> {
  return mergedObjects(layers, key => key === COPILOT_INSTRUCTIONS);
}
