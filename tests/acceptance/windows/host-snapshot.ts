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
async function output(file: string, args: readonly string[]): Promise<string> {
  try {
    const {stdout} = await run(file, [...args], {
      timeout: 20_000,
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
const OTHERS = /^(node|docker|git|limactl|ssh|colima|com\.docker\.[a-z.]+|devcontainer|qemu-system-[a-z0-9_]+)$/i;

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
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      stat: match[3] ?? '',
      rss: Number(match[4]),
      etime: match[5] ?? '',
      exe: path.basename(exe),
      kind: EDITOR_PATH.test(exe) ? kindOf(command) : 'other',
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
  const folder = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
  if (folder === undefined || folder === '') {
    return 'no pids folder';
  }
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
    `processes ${String(rows.length)}`,
    `editor ${String(editor.length)} (${tally(editor.map(row => row.kind))}), rss ${String(Math.round(editorRss / 1024))} MiB`,
    `main open files: ${mainFiles.join(' | ') || 'no main process'}`,
    `others: ${tally(others.map(row => row.exe)) || 'none'}`,
    `zombies ${String(zombies.length)}${zombies.length === 0 ? '' : ` (${tally(zombies.map(row => `${row.exe}:${row.kind}`))})`}`,
    `pids/: ${pidRecords(rows)}`,
  ].join('; ');
}
