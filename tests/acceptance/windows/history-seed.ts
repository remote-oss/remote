/**
 * @fileoverview The folder-history seed a relaunch runs between the stop and the start, in its own process: the one
 * place of the harness that imports the product's store, so the seed writes through it and never holds a copy of
 * the files' shape. It reads the relaunch's request, removes every file of the companion's history folder and the
 * earlier version's key of the companion's state entry (unless the row holds the key on purpose, as a migration
 * row does), writes the seed through the store, and checks the read-back through the same store, which holds one
 * entry per path under a host, before it exits.
 */

import {existsSync, readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {HISTORY_FOLDER} from './stored-history.ts';
import {
  FOLDER_HISTORY_KEY,
  historyStoreOf,
} from '../../../packages/remote-ssh/src/companion/folder-history.ts';
import type {HostHistory} from '../../../packages/lib-companion/src/payloads.ts';
import {
  NODE_EVENT_FILES,
  newSession,
} from '../../../packages/lib-state/src/event-files.ts';

/** The companion's extension id: the owner of the earlier version's key in the profile's state. */
const COMPANION = 'remote-oss.remote-ssh';

/** The request as the seed reads it of the relaunch's folder: what the row asked to seed, and whether it holds the legacy key on purpose. */
interface SeedRequest {
  globalState?: {extension: string; entries: Record<string, unknown>};
  history?: HostHistory[];
}

/** Removes the earlier version's history key from the companion's entry of the profile's state, in one transaction: a state database that is not there holds nothing to clear, and an entry without the key is left as it stands. */
function clearLegacyHistoryKey(userData: string): void {
  const file = path.join(userData, 'User', 'globalStorage', 'state.vscdb');
  if (!existsSync(file)) {
    return;
  }
  const database = new DatabaseSync(file);
  try {
    database.exec('BEGIN');
    try {
      const record = database
        .prepare('SELECT value FROM ItemTable WHERE key = ?')
        .get(COMPANION) as {value: string} | undefined;
      if (record !== undefined) {
        const stored = JSON.parse(record.value) as Record<string, unknown>;
        if (FOLDER_HISTORY_KEY in stored) {
          const kept: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(stored)) {
            if (key !== FOLDER_HISTORY_KEY) {
              kept[key] = value;
            }
          }
          database
            .prepare(
              'INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)',
            )
            .run(COMPANION, JSON.stringify(kept));
        }
      }
      database.exec('COMMIT');
    } catch (caught) {
      database.exec('ROLLBACK');
      throw caught;
    }
  } finally {
    database.close();
  }
}

/**
 * Seeds the companion's folder history with `hosts`: it removes every file of the history folder, clears the
 * earlier version's key unless `keepLegacy` asks to hold it, and records each host's entries from oldest to newest
 * through the product's store, so the first stands most recent.
 */
async function seed(
  userData: string,
  hosts: HostHistory[],
  keepLegacy: boolean,
): Promise<void> {
  const folder = path.join(userData, ...HISTORY_FOLDER);
  for (const name of NODE_EVENT_FILES.names(folder)) {
    NODE_EVENT_FILES.remove(path.join(folder, name));
  }
  if (!keepLegacy) {
    clearLegacyHistoryKey(userData);
  }
  let tick = 0;
  const store = historyStoreOf({
    folder,
    session: newSession(),
    files: NODE_EVENT_FILES,
    legacy: {get: () => undefined},
    now: () => tick++,
  });
  for (const host of hosts) {
    for (const entry of [...host.entries].reverse()) {
      await store.recordOpened(host.hostKey, entry);
    }
  }
}

/** The seed's read-back through the product's store, with no earlier layer: it stands the seed's store shape. */
function readbackOf(userData: string): HostHistory[] {
  return historyStoreOf({
    folder: path.join(userData, ...HISTORY_FOLDER),
    session: 'read-back',
    files: NODE_EVENT_FILES,
    legacy: {get: () => undefined},
    now: () => 0,
  }).stored();
}

/**
 * What the store holds of the seed `hosts`: per host, one entry per path, the first standing, in the seed's host and
 * entry order. The store's key is the path under its host, so a path the seed lists twice under a host stands once,
 * and the read-back is compared against this shape rather than the seed's repeats.
 */
function storedShapeOf(hosts: readonly HostHistory[]): HostHistory[] {
  return hosts.map(host => {
    const seen = new Set<string>();
    return {
      hostKey: host.hostKey,
      entries: host.entries.filter(entry => {
        if (seen.has(entry.path)) {
          return false;
        }
        seen.add(entry.path);
        return true;
      }),
    };
  });
}

const [relaunchFolder, userData] = process.argv.slice(2);
if (
  relaunchFolder === undefined ||
  userData === undefined ||
  !existsSync(path.join(relaunchFolder, 'request.json'))
) {
  console.error('usage: history-seed.ts <relaunch folder> <user data folder>');
  process.exit(2);
}
const request = JSON.parse(
  readFileSync(path.join(relaunchFolder, 'request.json'), 'utf8'),
) as SeedRequest;
if (request.history === undefined) {
  process.exit(0);
}
const keepLegacy =
  request.globalState?.extension === COMPANION &&
  request.globalState.entries[FOLDER_HISTORY_KEY] !== undefined;
try {
  await seed(userData, request.history, keepLegacy);
  const expected = storedShapeOf(request.history);
  const readback = readbackOf(userData);
  if (JSON.stringify(readback) !== JSON.stringify(expected)) {
    console.error(
      `the seed's read-back stands ${JSON.stringify(readback)}, the seed's store shape gives ${JSON.stringify(expected)}`,
    );
    process.exit(1);
  }
} catch (error) {
  console.error(String(error));
  process.exit(1);
}
