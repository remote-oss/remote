/**
 * @fileoverview The profile's global state as the editor keeps it on disk, and the entries of an extension in it,
 * read between the editor's writes.
 */

import path from 'node:path';
import {variable} from './harness.ts';
import {readStateDatabase} from './state-database.ts';

/** The entries of the profile's global state, by key: the editor's `state.vscdb`, read between its writes. */
function globalState(): Map<string, string> {
  const rows = readStateDatabase(
    path.join(variable('HARNESS_USER_DATA'), 'User/globalStorage/state.vscdb'),
    database =>
      database.prepare('SELECT key, value FROM ItemTable').all() as Array<{
        key: string;
        value: string;
      }>,
  );
  return new Map(rows.map(entry => [entry.key, entry.value]));
}

/** The names whose entry differs between `before` and `after`, added, changed or removed, sorted. */
export function changedKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort();
}

/** The named extension's global state: the entries it stored under its own key, by name. */
export function extensionStateOf(
  extension: string,
): Promise<Record<string, unknown>> {
  const stored = globalState().get(extension);
  return Promise.resolve(
    stored === undefined ? {} : (JSON.parse(stored) as Record<string, unknown>),
  );
}

/** The Remote - SSH extension's global state: the entries it stored under its own key, by name. */
export function extensionState(): Promise<Record<string, unknown>> {
  return extensionStateOf('remote-oss.remote-ssh');
}

/** The names of the keys of the profile's global state that start with `prefix`, sorted. */
export function stateKeyNames(prefix: string): string[] {
  return [...globalState().keys()].filter(key => key.startsWith(prefix)).sort();
}

/** A runtime label formatter as core keeps it in the profile's cache: its authority and the fields of its formatting. */
export interface CachedLabelFormatter {
  authority: string;
  formatting: {
    label?: string;
    separator?: string;
    tildify?: boolean;
    workspaceSuffix?: string;
    workspaceTooltip?: string;
  };
}

/**
 * The runtime label formatters core keeps in the profile's cache, newest first: the ones a window registered once its
 * host reported, which core registers again at the start of every later window.
 */
export function cachedLabelFormatters(): CachedLabelFormatter[] {
  const stored = globalState().get('memento/cachedResourceLabelFormatters2');
  const formatters =
    stored === undefined
      ? undefined
      : (
          JSON.parse(stored) as {
            formatters?: Array<{
              authority?: string;
              formatting?: CachedLabelFormatter['formatting'];
            }>;
          }
        ).formatters;
  return (formatters ?? []).flatMap(each =>
    each.authority === undefined
      ? []
      : [{authority: each.authority, formatting: each.formatting ?? {}}],
  );
}

/** The authorities of the cached runtime label formatters, newest first. */
export function cachedLabelAuthorities(): string[] {
  return cachedLabelFormatters().map(each => each.authority);
}
