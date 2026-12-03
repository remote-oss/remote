/**
 * @fileoverview The profile's global state as the editor keeps it on disk, and the entries of the Remote - SSH
 * extension in it, read between the editor's writes.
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

/** The Remote - SSH extension's global state: the entries it stored under its own key, by name. */
export function extensionState(): Promise<Record<string, unknown>> {
  const stored = globalState().get('remote-oss.remote-ssh');
  return Promise.resolve(
    stored === undefined ? {} : (JSON.parse(stored) as Record<string, unknown>),
  );
}

/**
 * The authorities of the runtime label formatters core keeps in the profile's cache, newest first: the ones a window
 * registered once its host reported, which core registers again at the start of every later window.
 */
export function cachedLabelAuthorities(): string[] {
  const stored = globalState().get('memento/cachedResourceLabelFormatters2');
  const formatters =
    stored === undefined
      ? undefined
      : (JSON.parse(stored) as {formatters?: Array<{authority?: string}>})
          .formatters;
  return (formatters ?? []).flatMap(each =>
    each.authority === undefined ? [] : [each.authority],
  );
}

/** The `workspaceSuffix` of each runtime label formatter the profile's cache holds for the authority `authority`. */
export function cachedWorkspaceSuffixes(authority: string): string[] {
  const stored = globalState().get('memento/cachedResourceLabelFormatters2');
  const formatters =
    stored === undefined
      ? undefined
      : (
          JSON.parse(stored) as {
            formatters?: Array<{
              authority?: string;
              formatting?: {workspaceSuffix?: string};
            }>;
          }
        ).formatters;
  return (formatters ?? []).flatMap(each =>
    each.authority === authority &&
    each.formatting?.workspaceSuffix !== undefined
      ? [each.formatting.workspaceSuffix]
      : [],
  );
}
