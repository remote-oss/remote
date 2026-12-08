/**
 * The remote-target command of the rows (tools/remote-target.test.ts), run as
 * `node remote-target-run.fixture.ts <settings.json> <the command's arguments...>`: the command with its ssh, scp and
 * git replaced by the stand-ins of remote-target-stand-ins.ts, started the way a program is on every platform.
 */
import {fileURLToPath} from 'node:url';
import {main} from './remote-target.ts';

const [settingsFile = '', ...commandArguments] = process.argv.slice(2);
const standIns = fileURLToPath(
  new URL('remote-target-stand-ins.ts', import.meta.url),
);

function standIn(name: string): [string, string, string, string] {
  return [process.execPath, standIns, settingsFile, name];
}

process.exitCode = await main(commandArguments, {
  sshCommand: standIn('ssh'),
  scpCommand: standIn('scp'),
  gitCommand: standIn('git'),
});
