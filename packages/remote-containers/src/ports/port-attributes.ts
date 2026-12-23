/**
 * @fileoverview The port attributes a dev container configuration carries, as the two machine settings that core reads
 * them from.
 */

import {isRecord} from '../extensions/extension-list.ts';
import {layerSettings} from '../settings/layer-settings.ts';
import type {MachineSettings} from '../settings/machine-settings.ts';

/** The setting that holds the attributes of each declared port. */
export const PORTS_SETTING = 'remote.portsAttributes';

/** The setting that holds the attributes of every other port. */
export const OTHER_PORTS_SETTING = 'remote.otherPortsAttributes';

/** The entries of `attributes` whose key does not start with a dash, which marks a port that is not forwarded. */
function forwardedEntries(
  attributes: Record<string, unknown>,
): Array<[string, unknown]> {
  return Object.entries(attributes).filter(([key]) => !key.startsWith('-'));
}

/**
 * The machine settings for the merged configuration's port attributes: a port key a layer names replaces the
 * top-level entry for that key whole, and the last layer's `otherPortsAttributes` replaces the top-level one whole.
 */
export function portAttributeSettings(merged: unknown): MachineSettings {
  if (!isRecord(merged)) {
    return {};
  }
  const layers = layerSettings(merged);
  const named = [
    merged.portsAttributes,
    ...layers.map(layer => layer[PORTS_SETTING]),
  ].filter(isRecord);
  const others = [
    merged.otherPortsAttributes,
    ...layers.map(layer => layer[OTHER_PORTS_SETTING]),
  ].filter(isRecord);
  // The CLI gives a merged configuration an empty `portsAttributes` when no layer has one, which is no attribute.
  const entries = named.flatMap(attributes => forwardedEntries(attributes));
  return {
    ...(entries.length === 0
      ? {}
      : {[PORTS_SETTING]: Object.fromEntries(entries)}),
    ...(others.length === 0 ? {} : {[OTHER_PORTS_SETTING]: others.at(-1)}),
  };
}

/** The attribute that makes core show its dialog when the local port is not the one asked for. */
const REQUIRE_LOCAL_PORT = 'requireLocalPort';

/** `attributes` without `requireLocalPort`, when it is a record of attributes. */
function withoutRequireLocalPortOf(attributes: unknown): unknown {
  if (!isRecord(attributes)) {
    return attributes;
  }
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => key !== REQUIRE_LOCAL_PORT),
  );
}

/**
 * The port attribute settings of `settings` as the connect writes them: every attribute but `requireLocalPort`, which
 * only reaches core once the declared forwards have settled: core reads the attribute when it forwards a port, and shows
 * its mismatch dialog for a forward made after its own cooldown, which a declared port must not get.
 */
export function withoutRequireLocalPort(
  settings: MachineSettings,
): MachineSettings {
  const ports = settings[PORTS_SETTING];
  const others = settings[OTHER_PORTS_SETTING];
  return {
    ...settings,
    ...(isRecord(ports)
      ? {
          [PORTS_SETTING]: Object.fromEntries(
            Object.entries(ports).map(([key, attributes]) => [
              key,
              withoutRequireLocalPortOf(attributes),
            ]),
          ),
        }
      : {}),
    ...(isRecord(others)
      ? {[OTHER_PORTS_SETTING]: withoutRequireLocalPortOf(others)}
      : {}),
  };
}

/**
 * The port attribute settings in full, when `requireLocalPort` is among them and the connect left it out; none
 * otherwise, since then the connect's own write is the whole.
 */
export function requireLocalPortSettings(merged: unknown): MachineSettings {
  const full = portAttributeSettings(merged);
  return JSON.stringify(withoutRequireLocalPort(full)) === JSON.stringify(full)
    ? {}
    : full;
}

/**
 * The change of the machine settings file that removes `requireLocalPort` from its port attributes: the two keys the
 * file holds with it, each without it; no key when the file holds none.
 */
export function withoutRequireLocalPortIn(file: unknown): MachineSettings {
  if (!isRecord(file)) {
    return {};
  }
  const held = Object.fromEntries(
    [PORTS_SETTING, OTHER_PORTS_SETTING]
      .filter(key => key in file)
      .map(key => [key, file[key]]),
  );
  const cleared = withoutRequireLocalPort(held);
  return Object.fromEntries(
    Object.entries(cleared).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(held[key]),
    ),
  );
}

/** Whether `attributes` is a record that holds `requireLocalPort`. */
function asksRequireLocalPort(attributes: unknown): boolean {
  return isRecord(attributes) && REQUIRE_LOCAL_PORT in attributes;
}

/** The names of the entries of `settings` that hold `requireLocalPort`: its ports, then `otherPortsAttributes`. */
export function requireLocalPortKeysOf(settings: MachineSettings): string[] {
  const ports = settings[PORTS_SETTING];
  return [
    ...(isRecord(ports)
      ? Object.entries(ports)
          .filter(([, attributes]) => asksRequireLocalPort(attributes))
          .map(([port]) => port)
      : []),
    ...(asksRequireLocalPort(settings[OTHER_PORTS_SETTING])
      ? ['otherPortsAttributes']
      : []),
  ];
}

/** Whether `requireLocalPort` is in a named port's entry of `ports`, or in the other ports' entry `others`. */
export function holdsRequireLocalPort(
  ports: unknown,
  others: unknown,
): boolean {
  const cleared = withoutRequireLocalPort({
    [PORTS_SETTING]: ports,
    [OTHER_PORTS_SETTING]: others,
  });
  return (
    JSON.stringify(cleared[PORTS_SETTING]) !== JSON.stringify(ports) ||
    JSON.stringify(cleared[OTHER_PORTS_SETTING]) !== JSON.stringify(others)
  );
}

/** The entries of the two port keys of `file` that `withoutRequireLocalPortIn` changes, as the file holds them. */
export function requireLocalPortHeldIn(file: unknown): MachineSettings {
  if (!isRecord(file)) {
    return {};
  }
  return Object.fromEntries(
    Object.keys(withoutRequireLocalPortIn(file)).map(key => [key, file[key]]),
  );
}
