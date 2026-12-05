/**
 * @fileoverview Card #4260's probe (a proof branch, never merges): a one-line picture of the client's processes and file
 * handles, printed at every local window open and at a window's activation timeout. It names processes by their
 * executable's base name and their `--type=` flags only, never their whole command line.
 */

import {execFile} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);

/** The output of `file args`, or a short note of why there is none. */
async function output(file: string, args: readonly string[], timeout = 20_000): Promise<string> {
  try {
    const {stdout} = await run(file, [...args], {
      timeout,
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout;
  } catch (caught) {
    const text = caught instanceof Error ? caught.message : String(caught);
    return `(${path.basename(file)} failed: ${text.split('\n')[0] ?? ''})`;
  }
}

/** One process: its pid, parent, state, resident KiB, age, executable base name and kind. */
interface ProcessRow {
  pid: number;
  ppid: number;
  stat: string;
  rss: number;
  etime: string;
  exe: string;
  kind: string;
}

/** An executable path of the editor's own processes. */
const EDITOR_PATH = /codium|electron|visual studio code|code - oss|code helper/i;

/** Processes outside the editor that the rows start or lean on, by executable base name. */
const OTHERS = /^(node|docker|git|limactl|ssh|colima|com\.docker\.[a-z.]+|devcontainer|qemu-system-[a-z0-9_]+|com\.apple\.Virtualization\.VirtualMachine|vz[a-z-]*)$/i;

/** The executable part of a command line: everything before its first ` --`, as a macOS app path holds spaces. */
function executableOf(command: string): string {
  const cut = command.indexOf(' --');
  return cut === -1 ? command : command.slice(0, cut);
}

/** The editor process kind: `main` with no `--type=`, else every `--type=` value and the utility sub-type's last part. */
function kindOf(command: string): string {
  const types = [...command.matchAll(/--type=(\S+)/g)].map(match => match[1]);
  if (types.length === 0) {
    return 'main';
  }
  const sub = /--utility-sub-type=(\S+)/.exec(command)?.[1];
  return [...types, ...(sub === undefined ? [] : [sub.replace(/^.*\./, '')])].join('/');
}

/** Every process of the client, from `ps`. */
async function processes(): Promise<ProcessRow[] | string> {
  const text = await output('ps', [
    '-A',
    '-o',
    'pid=,ppid=,stat=,rss=,etime=,command=',
  ]);
  if (text.startsWith('(')) {
    return text;
  }
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match === null) {
      continue;
    }
    const command = match[6] ?? '';
    const exe = executableOf(command);
    const editor = EDITOR_PATH.test(exe);
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      stat: match[3] ?? '',
      rss: Number(match[4]),
      etime: match[5] ?? '',
      // A process outside the editor is named by its first word: `limactl hostagent …` has no ` --` to cut at.
      exe: path.basename(editor ? exe : (command.split(/\s+/)[0] ?? '')),
      kind: editor ? kindOf(command) : 'other',
    });
  }
  return rows;
}

/** `key count` pairs, most first. */
function tally(keys: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => `${key} ${String(count)}`)
    .join(', ');
}

/** The open files of process `pid`: how many, and how many of each type, from `lsof`. */
async function openFiles(pid: number): Promise<string> {
  const text = await output('lsof', ['-n', '-P', '-p', String(pid)]);
  if (text.startsWith('(')) {
    return text;
  }
  const types = text
    .split('\n')
    .slice(1)
    .filter(line => line.trim() !== '')
    .map(line => line.trim().split(/\s+/)[4] ?? '?');
  return `${String(types.length)} (${tally(types)})`;
}

/** The agent's `pids/` records: each pid, the name it holds, and whether it runs, with its state. */
function pidRecords(rows: readonly ProcessRow[]): string {
  const variable = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
  if (variable === undefined || variable === '') {
    return 'no pids folder';
  }
  // The agent's folder is the variable's parent, and its window records are that folder's pids/ (window-agent extension.ts).
  const folder = path.join(path.dirname(variable), 'pids');
  let entries: string[];
  try {
    entries = readdirSync(folder);
  } catch (caught) {
    return `pids folder unreadable: ${String(caught)}`;
  }
  return entries
    .filter(entry => /^\d+$/.test(entry))
    .map(entry => {
      let name = '?';
      try {
        name = readFileSync(path.join(folder, entry), 'utf8').trim().slice(0, 40);
      } catch {
        // a record removed while it was read
      }
      const row = rows.find(each => each.pid === Number(entry));
      return `${entry} ${name} ${row === undefined ? 'gone' : `${row.stat} ${row.etime}`}`;
    })
    .join('; ');
}

/** The system's file and process counts and this process's limits. */
async function limits(): Promise<string> {
  const own = (await output('sh', ['-c', 'ulimit -n; ulimit -Hn; ulimit -u']))
    .trim()
    .split('\n')
    .join('/');
  if (process.platform === 'darwin') {
    const sysctl = (
      await output('sysctl', [
        '-n',
        'kern.num_files',
        'kern.maxfiles',
        'kern.maxfilesperproc',
        'kern.num_tasks',
        'kern.maxproc',
      ])
    )
      .trim()
      .split('\n')
      .join('/');
    const launchd = (await output('launchctl', ['limit', 'maxfiles'])).trim().replace(/\s+/g, ' ');
    return `ulimit n/Hn/u ${own}; kern files/maxfiles/perproc/tasks/maxproc ${sysctl}; launchctl ${launchd}`;
  }
  let fileNr = '?';
  try {
    fileNr = readFileSync('/proc/sys/fs/file-nr', 'utf8').trim().replace(/\s+/g, '/');
  } catch {
    // not Linux
  }
  return `ulimit n/Hn/u ${own}; file-nr ${fileNr}`;
}

/** The client's memory: macOS's page counts (MiB) and swap and free percentage, or Linux's MemAvailable. */
async function memory(): Promise<string> {
  if (process.platform !== 'darwin') {
    try {
      const info = readFileSync('/proc/meminfo', 'utf8');
      return /MemAvailable:\s+\d+ kB/.exec(info)?.[0] ?? 'no MemAvailable';
    } catch {
      return 'no /proc/meminfo';
    }
  }
  const stat = await output('vm_stat', []);
  const pageSize = Number(/page size of (\d+) bytes/.exec(stat)?.[1] ?? '4096');
  const pages = (label: string): string => {
    const count = new RegExp(`${label}:\\s+(\\d+)`).exec(stat)?.[1];
    return count === undefined ? '?' : String(Math.round((Number(count) * pageSize) / 1048576));
  };
  const swap = (await output('sysctl', ['-n', 'vm.swapusage'])).trim().replace(/\s+/g, ' ');
  const free = /free percentage: (\d+%)/.exec(await output('memory_pressure', ['-Q']))?.[1] ?? '?';
  return `memory MiB free ${pages('Pages free')}, active ${pages('Pages active')}, inactive ${pages('Pages inactive')}, wired ${pages('Pages wired down')}, compressor ${pages('Pages occupied by compressor')}, swapins ${new RegExp('Swapins:\\s+(\\d+)').exec(stat)?.[1] ?? '?'}, swapouts ${new RegExp('Swapouts:\\s+(\\d+)').exec(stat)?.[1] ?? '?'}; swap ${swap}; free ${free}`;
}

/** The newest folder in `folder` by its name (the editor names its sessions by time), or undefined. */
function newestFolder(folder: string, prefix = ''): string | undefined {
  try {
    const names = readdirSync(folder)
      .filter(name => name.startsWith(prefix))
      .sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));
    const last = names.at(-1);
    return last === undefined ? undefined : path.join(folder, last);
  } catch {
    return undefined;
  }
}

/** The last `count` lines of `file` that match `pattern`, or a note of why there are none. */
function linesOf(file: string, pattern: RegExp, count: number): string {
  try {
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => pattern.test(line))
      .slice(-count)
      .map(line => line.slice(0, 240));
    return lines.length === 0 ? '(none)' : lines.join(' ⏎ ');
  } catch (caught) {
    return `(unreadable: ${String(caught)})`;
  }
}

/**
 * What a timeout adds (#4260 leg C): the editor's newest session's main.log tail and its newest window's extension
 * host lines, macOS's memory kill records of the last ten minutes, and the engine VM's size.
 */
export async function timeoutExtras(): Promise<string> {
  const userData = process.env.HARNESS_USER_DATA ?? '';
  const session = userData === '' ? undefined : newestFolder(path.join(userData, 'logs'));
  let logs = `no logs folder under ${userData === '' ? '(HARNESS_USER_DATA unset)' : userData}`;
  if (session !== undefined) {
    const windowFolder = newestFolder(session, 'window');
    const windows = (() => {
      try {
        return readdirSync(session).filter(name => name.startsWith('window')).join(',');
      } catch {
        return '?';
      }
    })();
    logs = [
      `session ${path.basename(session)} windows [${windows}]`,
      `newest ${windowFolder === undefined ? 'none' : path.basename(windowFolder)} renderer.log extension host lines: ${windowFolder === undefined ? '-' : linesOf(path.join(windowFolder, 'renderer.log'), /extension host|exthost|Extension host/i, 12)}`,
      `its exthost folder: ${windowFolder === undefined ? '-' : (() => { try { return readdirSync(path.join(windowFolder, 'exthost')).join(',') || '(empty)'; } catch { return '(none)'; } })()}`,
      `main.log tail: ${linesOf(path.join(session, 'main.log'), /./, 15)}`,
    ].join('; ');
  }
  let kills = 'not macOS';
  if (process.platform === 'darwin') {
    const text = await output('log', [
      'show',
      '--last',
      '10m',
      '--style',
      'compact',
      '--predicate',
      'eventMessage CONTAINS[c] "memorystatus" OR eventMessage CONTAINS[c] "jetsam"',
    ], 90_000);
    const lines = text
      .split('\n')
      .filter(line => /memorystatus|jetsam/i.test(line))
      .slice(-25)
      .map(line => line.slice(0, 220));
    kills = `${String(lines.length)} lines: ${lines.join(' ⏎ ') || '(none)'}`;
  }
  const colima = (await output('colima', ['list'])).trim().replace(/\n/g, ' ⏎ ');
  const memsize = (await output('sysctl', ['-n', 'hw.memsize'])).trim();
  return `logs: ${logs} | memorystatus/jetsam (10 min): ${kills} | colima: ${colima} | hw.memsize ${memsize}`;
}

/** The one-line picture: limits, the editor's processes by kind, the main processes' open files, others, zombies, pids/. */
export async function hostSnapshot(): Promise<string> {
  const rows = await processes();
  if (typeof rows === 'string') {
    return `${await limits()}; ps: ${rows}`;
  }
  const editor = rows.filter(row => row.kind !== 'other');
  const mains = editor.filter(row => row.kind === 'main');
  const mainFiles: string[] = [];
  for (const main of mains) {
    mainFiles.push(`${main.exe} ${String(main.pid)} rss ${String(main.rss)} KiB: ${await openFiles(main.pid)}`);
  }
  const others = rows.filter(row => row.kind === 'other' && OTHERS.test(row.exe));
  const zombies = rows.filter(row => row.stat.startsWith('Z'));
  const editorRss = editor.reduce((sum, row) => sum + row.rss, 0);
  return [
    await limits(),
    await memory(),
    `processes ${String(rows.length)}`,
    `editor ${String(editor.length)} (${tally(editor.map(row => row.kind))}), rss ${String(Math.round(editorRss / 1024))} MiB`,
    `main open files: ${mainFiles.join(' | ') || 'no main process'}`,
    `others: ${tally(others.map(row => row.exe)) || 'none'}, rss ${String(Math.round(others.reduce((sum, row) => sum + row.rss, 0) / 1024))} MiB`,
    `zombies ${String(zombies.length)}${zombies.length === 0 ? '' : ` (${tally(zombies.map(row => `${row.exe}:${row.kind}`))})`}`,
    `pids/: ${pidRecords(rows)}`,
  ].join('; ');
}
