/**
 * @fileoverview What the reopen notification keeps in the editor's state databases (card #3665, F-0402): the time of
 * the user's choice not to be asked again, in the folder's own workspace storage or in the profile's global storage,
 * and the time of the last reset, which only the global storage holds.
 */

import {existsSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {variable} from './harness.ts';
import {readStateDatabase} from './state-database.ts';

/** The key of the extension in the databases' item table: its mementos are one JSON value under it. */
const EXTENSION_KEY = 'remote-oss.remote-containers';

/** The key of the notification's own value inside the extension's mementos. */
const NOTIFICATION_KEY = 'remote-oss.remote-containers.reopenNotification';

/** The stored choice: when the user chose not to be asked, and when the choices were last reset. */
export interface StoredReopenChoice {
  suppressedAt?: number;
  resetAt?: number;
}

/** The notification's value in the mementos of the state database `file`; none when it holds none. */
function choiceIn(file: string): StoredReopenChoice | undefined {
  const text = readStateDatabase(file, database => {
    const entry = database
      .prepare('SELECT value FROM ItemTable WHERE key = ?')
      .get(EXTENSION_KEY);
    return typeof entry?.value === 'string' ? entry.value : undefined;
  });
  if (text === undefined) {
    return undefined;
  }
  const mementos = JSON.parse(text) as Record<string, unknown>;
  const stored = mementos[NOTIFICATION_KEY];
  return typeof stored === 'object' && stored !== null ? stored : undefined;
}

/** The choices the launch's profile and each of its workspaces keep, read at this moment. */
export function reopenChoices(): {
  global: StoredReopenChoice | undefined;
  workspaces: StoredReopenChoice[];
} {
  const user = path.join(variable('HARNESS_USER_DATA'), 'User');
  const globalFile = path.join(user, 'globalStorage', 'state.vscdb');
  const folder = path.join(user, 'workspaceStorage');
  return {
    global: existsSync(globalFile) ? choiceIn(globalFile) : undefined,
    workspaces: existsSync(folder)
      ? readdirSync(folder).flatMap(entry => {
          const file = path.join(folder, entry, 'state.vscdb');
          const choice = existsSync(file) ? choiceIn(file) : undefined;
          return choice === undefined ? [] : [choice];
        })
      : [],
  };
}
