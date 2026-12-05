/**
 * @fileoverview The run's Windows SSH host (card #2652): `winhost`, Windows' OpenSSH Server on 127.0.0.1, which the
 * platform workflow's Windows job starts with key authentication and Windows PowerShell as its shell. The first row
 * reaches it with plain `ssh` through the run's ssh_config, as the product's windows will; the second opens a window on
 * `winhost-unknown`, which has no platform stored, and on a Windows client asks it in the platform pick (ruling-3943-windows-asks-platform), and the third on `winhost`, whose platform the launch stores as Windows;
 * the launch permits pseudo-terminals, so no row writes a setting except to put back the platform that the pick stored.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {appendScript, recordLines, variable} from '../windows/harness.ts';
import {
  platformAnswer,
  setting,
  storedPlatform,
} from '../windows/maintenance.ts';
import {connectedOnWinhost} from './winhost-support.ts';

const execFileAsync = promisify(execFile);

/** The part of the log line that says the host reported its platform as Windows when the stored entry was none. */
const REPORTED = 'the host reports windows';

describe('the Windows SSH host of the run (card #2652)', function () {
  this.timeout(60_000);

  it('contracts harness: winhost answers plain ssh through the run’s ssh_config with the run’s key, in Windows PowerShell', async () => {
    const {stdout} = await execFileAsync('ssh', [
      '-F',
      variable('HARNESS_SSH_CONFIG'),
      'winhost',
      '$PSVersionTable.PSEdition',
    ]);
    deepStrictEqual(stdout.trim(), 'Desktop');
  });

  it('ruling-3943-windows-asks-platform (c1835-win): on a Windows client the first window on winhost-unknown, with no platform stored, shows the platform pick, Windows connects it and the log says the host reports it, the choice is stored for the host, and a second window on it asks nothing', async function () {
    this.timeout(900_000);
    const before = storedPlatform();
    appendScript([{...platformAnswer('windows'), window: 'c1835-win'}]);
    try {
      const {logged} = await connectedOnWinhost(
        'winhost-unknown',
        'c1835-win',
        lines => lines.some(line => line.includes(REPORTED)),
      );
      const stored = storedPlatform();
      await connectedOnWinhost(
        'winhost-unknown',
        'c1835-win-again',
        () => true,
      );
      deepStrictEqual(
        {
          picks: recordLines('platformPick', 'c1835-win').map(line => [
            line.question,
            line.items,
            line.answer,
          ]),
          reported: logged.some(line => line.includes(REPORTED)),
          stored: (stored as Record<string, string> | undefined)?.[
            'winhost-unknown'
          ],
          again: recordLines('platformPick', 'c1835-win-again'),
        },
        {
          picks: [
            [
              'Select the platform of the remote host "winhost-unknown"',
              ['Linux', 'Windows', 'macOS'],
              'windows',
            ],
          ],
          reported: true,
          stored: 'windows',
          again: [],
        },
      );
    } finally {
      await setting('remote.SSH.remotePlatform', before);
    }
  });

  it('F-2106 AC-14 (ruling-1606-no-tty-warning): on a host decided as Windows, with the setting on and no RequestTTY in the shared mode, the connection command has no -T, ssh writes no warning, and the window connects', async function () {
    this.timeout(600_000);
    const {commands, logged} = await connectedOnWinhost(
      'winhost',
      'r1606-win',
      () => true,
    );
    deepStrictEqual(
      [
        commands.length > 0,
        commands.some(command => command.split(' ').includes('-T')),
        logged.filter(line => line.includes('Pseudo-terminal')),
      ],
      [true, false, []],
    );
  });
});
