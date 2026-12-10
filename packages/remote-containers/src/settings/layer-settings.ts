/**
 * @fileoverview The values a merged configuration's `customizations.vscode` layers give, and the rules that merge
 * them: the settings, each key replaced whole by a later layer's value except the Copilot instructions, whose entries
 * every layer adds to; and the MCP configurations, merged by server name with the inputs collected.
 */

import {isRecord} from '../extensions/extension-list.ts';

/** The setting whose array entries the layers add to, where every other array is replaced by a later layer's. */
export const COPILOT_INSTRUCTIONS =
  'github.copilot.chat.codeGeneration.instructions';

/** The `property` of each `customizations.vscode` layer, in the merged order; a layer without an object of it is skipped. */
function layerValues(
  merged: Record<string, unknown>,
  property: 'settings' | 'mcp',
): Array<Record<string, unknown>> {
  const customizations = merged.customizations;
  const layers = isRecord(customizations) ? customizations.vscode : undefined;
  if (!Array.isArray(layers)) {
    return [];
  }
  return layers.flatMap(layer =>
    isRecord(layer) && isRecord(layer[property]) ? [layer[property]] : [],
  );
}

/** The `settings` of each `customizations.vscode` layer, in the merged order; a layer without an object of settings is skipped. */
export function layerSettings(
  merged: Record<string, unknown>,
): Array<Record<string, unknown>> {
  return layerValues(merged, 'settings');
}

/**
 * The layers' values merged in their order: each key takes the value of the last layer that sets it, whole, whatever
 * its type, except the keys `joins` names, whose array entries every layer adds to. The result is built from its
 * entries, so every key of the configuration stays a plain key.
 */
function lastLayerWins(
  layers: ReadonlyArray<Record<string, unknown>>,
  joins: (key: string) => boolean,
): Record<string, unknown> {
  const values = new Map<string, unknown>();
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      const earlier = values.get(key);
      values.set(
        key,
        joins(key) && Array.isArray(earlier) && Array.isArray(value)
          ? [...(earlier as unknown[]), ...(value as unknown[])]
          : value,
      );
    }
  }
  return Object.fromEntries(values);
}

/** The layers' settings merged: each key takes the last layer's value whole, the Copilot instructions' entries add up. */
export function layeredSettings(
  layers: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown> {
  return lastLayerWins(layers, key => key === COPILOT_INSTRUCTIONS);
}

/**
 * The layers' MCP configurations merged in their order: every server name keeps its later definition whole, the
 * `inputs` entries collect with the earlier layer's first, and no other key is kept. A layer whose `mcp` holds
 * neither an object of `servers` nor an array of `inputs` adds nothing. The result is built from its entries, so a
 * `__proto__` server name stays a plain key.
 */
export function layeredMcp(merged: unknown): Record<string, unknown> {
  if (!isRecord(merged)) {
    return {};
  }
  const servers = new Map<string, unknown>();
  const inputs: unknown[] = [];
  let hadServers = false;
  let hadInputs = false;
  for (const layer of layerValues(merged, 'mcp')) {
    if (isRecord(layer.servers)) {
      hadServers = true;
      for (const [name, definition] of Object.entries(layer.servers)) {
        servers.set(name, definition);
      }
    }
    if (Array.isArray(layer.inputs)) {
      hadInputs = true;
      const entries = layer.inputs as unknown[];
      inputs.push(...entries);
    }
  }
  return {
    ...(hadServers ? {servers: Object.fromEntries(servers)} : {}),
    ...(hadInputs ? {inputs} : {}),
  };
}
