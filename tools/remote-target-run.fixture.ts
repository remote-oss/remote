/**
 * The remote-target command of the rows (tools/remote-target.test.ts), run as
 * `node remote-target-run.fixture.ts <settings.json> <the command's arguments...>`: the command with its ssh, scp and
 * git replaced by the stand-ins of remote-target-stand-ins.ts, started the way a program is on every platform.
 */
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {main} from './remote-target.ts';

const [settingsFile = '', ...commandArguments] = process.argv.slice(2);
const standIns = fileURLToPath(
  new URL('remote-target-stand-ins.ts', import.meta.url),
);

function standIn(name: string): [string, string, string, string] {
  return [process.execPath, standIns, settingsFile, name];
}

/** How often the fixture looks for the run phase's wait. */
const POLL_MILLISECONDS = 100;

/**
 * Sends the command the console's key named by the settings' `STAND_IN_INTERRUPT` (`SIGINT` for Ctrl+C, `SIGBREAK` for
 * Ctrl+Break) once the run phase waits, by running the command's own handler as the key would.
 */
function interruptWhenWaiting(): void {
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<
    string,
    string | undefined
  >;
  const signal = settings.STAND_IN_INTERRUPT;
  if (signal !== 'SIGINT' && signal !== 'SIGBREAK') {
    return;
  }
  const waiting = `${settings.STAND_IN_CALLS ?? ''}.waiting`;
  const timer = setInterval(() => {
    if (existsSync(waiting)) {
      clearInterval(timer);
      process.emit(signal);
    }
  }, POLL_MILLISECONDS);
}

interruptWhenWaiting();

process.exitCode = await main(commandArguments, {
  sshCommand: standIn('ssh'),
  scpCommand: standIn('scp'),
  gitCommand: standIn('git'),
});
