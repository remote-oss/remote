import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** `text` with the backslashes of a Windows path written as slashes and the case folded, the form two paths are compared in. */
function comparable(text: string): string {
  return text.replaceAll('\\', '/').toLowerCase();
}

/** The ids of the processes of `listing`, lines of `id<TAB>command line`, whose command line holds `needle`, without `except`. */
export function processIdsHolding(
  listing: string,
  needle: string,
  except: number,
): number[] {
  const wanted = comparable(needle);
  return listing
    .split('\n')
    .map(line => line.trim().split('\t'))
    .filter(
      ([processId = '', ...command]) =>
        /^\d+$/.test(processId) &&
        comparable(command.join('\t')).includes(wanted),
    )
    .map(([processId = '']) => Number(processId))
    .filter(processId => processId !== except);
}

/** Lists the host's processes as lines of `id<TAB>command line`: `pgrep` has no equivalent on Windows, where the list comes from the process table. */
async function listing(platform: string): Promise<string> {
  if (platform === 'win32') {
    const {stdout} = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }',
    ]);
    return stdout;
  }
  const {stdout} = await execFileAsync('ps', ['-eo', 'pid=,args=']);
  return stdout.replace(/^\s*(\d+) /gm, '$1\t');
}

/** The ids of the host's processes whose command line holds `needle`, not counting this one: the image build of a folder holds its image tag. A listing that fails is the row's error, not an empty answer (card #3499: the swallowed pgrep error was the bug). */
export async function hostProcessIdsHolding(
  needle: string,
  platform: string = process.platform,
): Promise<number[]> {
  return processIdsHolding(await listing(platform), needle, process.pid);
}
