/**
 * @fileoverview A window on a host whose key is unknown, so that the connect stops at ssh's question about it, in
 * terminal mode with the login terminal shown or not.
 */

import {
  ASK_WITHOUT,
  askLines,
  freshKnown,
  hostBlock,
  writeConfig,
} from './config-keywords-support.ts';
import {openWindow, userSettings} from './harness.ts';

/**
 * Points the window's settings at a host `alias` whose key is unknown, in terminal mode with the login terminal shown
 * or not, and opens window `alias` on it.
 */
export async function openAsking(alias: string, shown: boolean): Promise<void> {
  const file = writeConfig(alias, [
    hostBlock(alias, askLines(freshKnown(alias)), ASK_WITHOUT),
  ]);
  await userSettings({
    'remote.SSH.configFile': file,
    'remote.SSH.useLocalServer': false,
    'remote.SSH.showLoginTerminal': shown,
    'remote.SSH.remotePlatform': {[alias]: 'linux'},
  });
  await openWindow(alias, alias);
}
