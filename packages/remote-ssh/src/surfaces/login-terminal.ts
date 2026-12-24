/**
 * @fileoverview Login terminals in the editor: each open creates one terminal that runs the invocation, reads its output
 * through the terminal data event as plain text, and tells how it ended. The one module of the login terminal that
 * touches `vscode`, and only for its types: the editor is a value it is given.
 */

import {execFile} from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  watch as watchFolderOf,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {promisify} from 'node:util';
import type * as vscode from 'vscode';
import {reapProcessGroup} from 'lib-host';
import {nodeTimer, type Scheduler} from 'lib-helper';
import {
  type Invocation,
  type LoginTerminals,
  type TerminalEnd,
  TerminalStream,
  argumentsFileText,
} from 'lib-ssh';
import {
  type ProcessPort,
  recordedProcessesOf,
  windowsProcessPort,
} from './process-tree.ts';

/** The reason names the port tells, by the editor's exit reason. */
function reasonOf(
  editor: Pick<typeof vscode, 'TerminalExitReason'>,
  reason: vscode.TerminalExitReason,
): TerminalEnd['reason'] {
  const reasons = new Map<vscode.TerminalExitReason, TerminalEnd['reason']>([
    [editor.TerminalExitReason.Process, 'process'],
    [editor.TerminalExitReason.User, 'user'],
    [editor.TerminalExitReason.Extension, 'extension'],
    [editor.TerminalExitReason.Shutdown, 'shutdown'],
  ]);
  return reasons.get(reason) ?? 'unknown';
}

/**
 * What the POSIX shell runs for a login terminal: ssh with the arguments after the file, then its exit status written
 * to the file, and an exit of 0. A terminal whose own process exits with a status other than 0 makes the editor show
 * "The terminal process … terminated with exit code" (its `terminal.integrated.showExitAlert`), which an ssh that
 * fails or is cancelled would raise at every connect that ends so; the status reaches us through the file instead.
 */
export const LOGIN_WRAPPER =
  'file="$1"; shift; "$@"; code=$?; printf "%s" "$code" > "$file"; exit 0';

/** The process a login terminal runs, in place of ssh itself. */
interface TerminalCommand {
  shellPath: string;
  shellArgs: string[];
  /** The variables the wrapper adds to the invocation's. */
  environment: Readonly<Record<string, string>>;
}

/** How long the terminal's output must be quiet after the status is written before the step ends. */
const OUTPUT_QUIET_MILLISECONDS = 100;

/** How often a status file is read where the folder's change events may not be enough. */
const STATUS_POLL_MILLISECONDS = 50;

/** The timers of the host. */
const HOST_SCHEDULER: Scheduler = {setTimer: nodeTimer};

/** What a watch of a folder is: it calls the listener at each change in the folder, and stops at `close`. */
export type FolderWatcher = (
  folder: string,
  listener: () => void,
) => {close(): void};

/** A watch that is never called and holds nothing. */
const NO_WATCH = {dispose: () => undefined};

/** The watch of status files that have none to watch. */
function watchNothing(): {dispose(): void} {
  return NO_WATCH;
}

/** The files that carry the status of a login terminal's ssh, and the wrapper that writes it. */
export interface StatusFiles {
  /** A new file's path in a folder that only this user can reach. */
  create(): string | undefined;
  /** The status written to `file`, none when nothing was; the file is gone after. */
  take(file: string): number | undefined;
  /**
   * Calls `onStatus` once with the status written to `file`, as soon as one is there; a status not yet whole is not
   * one. The file stays; `take` removes it.
   */
  watch(file: string, onStatus: (status: number) => void): {dispose(): void};
  /** The process that runs `invocation` and writes its exit status to `file`, then exits 0. */
  wrap(file: string, invocation: Invocation): TerminalCommand;
}

/** No status files: ssh is the terminal's own process. */
const NO_STATUS_FILES: StatusFiles = {
  create: () => undefined,
  take: () => undefined,
  watch: watchNothing,
  wrap: (file, invocation) => ({
    shellPath: invocation.program,
    shellArgs: invocation.arguments,
    environment: {},
  }),
};

/** The status written to `file`, none when it holds no whole number or cannot be read. */
function statusOf(file: string): number | undefined {
  try {
    const written = Number.parseInt(readFileSync(file, 'utf8'), 10);
    return Number.isNaN(written) ? undefined : written;
  } catch {
    return undefined;
  }
}

/**
 * Status files in private folders of the machine's temporary folder. The wrapper is a POSIX shell, and on Windows,
 * which has none that ssh's arguments could pass through unparsed, PowerShell on a script that reads them from a file.
 */
export function nodeStatusFiles(
  platform: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  watchFolder: FolderWatcher = (folder, listener) =>
    watchFolderOf(folder, () => {
      listener();
    }),
): StatusFiles {
  return {
    create: () =>
      join(mkdtempSync(join(tmpdir(), 'remote-oss-login-')), 'status'),
    take: file => {
      const status = statusOf(file);
      rmSync(dirname(file), {recursive: true, force: true});
      return status;
    },
    watch: (file, onStatus) => {
      if (platform !== 'win32') {
        return watchNothing();
      }
      let stopped = false;
      const folder = watchFolder(dirname(file), () => {
        read();
      });
      const poll = setInterval(() => {
        read();
      }, STATUS_POLL_MILLISECONDS);
      function stop(): void {
        stopped = true;
        folder.close();
        clearInterval(poll);
      }
      function read(): void {
        const status = stopped ? undefined : statusOf(file);
        if (status !== undefined) {
          stop();
          onStatus(status);
        }
      }
      return {dispose: stop};
    },
    wrap: (file, invocation) => {
      if (platform === 'win32') {
        const argvFile = join(dirname(file), 'argv.nul');
        writeFileSync(
          argvFile,
          argumentsFileText([invocation.program, ...invocation.arguments]),
          'utf8',
        );
        const script = join(dirname(file), 'run.cjs');
        writeFileSync(
          script,
          [
            "const fs = require('node:fs');",
            "const {spawn} = require('node:child_process');",
            "const created = Number(process.env['C5971_CREATED']);",
            'const started = Date.now() - Math.round(process.uptime() * 1000);',
            'const seen = Date.now();',
            "const parts = fs.readFileSync(process.argv[3], 'utf8').split('\\0');",
            'parts.pop();',
            "process.stdout.write('c5971-node first-line\\r\\n');",
            'const first = Date.now();',
            "const child = spawn(parts[0], parts.slice(1), {stdio: 'inherit'});",
            "child.on('spawn', () => {",
            "  const line = 'c5971-node times: process-start ' + (started - created) + ' script-running ' + (seen - created) + ' first-line ' + (first - created) + ' ssh-created ' + (Date.now() - created);",
            "  fs.writeFileSync(require('node:path').join(require('node:os').tmpdir(), 'c5971-times.txt'), line);",
            "  process.stdout.write(line + '\\r\\n');",
            '});',
            "child.on('exit', code => {",
            "  fs.writeFileSync(process.argv[2], String(code ?? 255));",
            '  process.exit(0);',
            '});',
          ].join('\n'),
          'utf8',
        );
        return {
          shellPath: process.execPath,
          shellArgs: [script, file, argvFile],
          environment: {
            ELECTRON_RUN_AS_NODE: '1',
            C5971_CREATED: String(Date.now()),
          },
        };
      }
      return {
        shellPath: '/bin/sh',
        shellArgs: [
          '-c',
          LOGIN_WRAPPER,
          'sh',
          file,
          invocation.program,
          ...invocation.arguments,
        ],
        environment: {},
      };
    },
  };
}

const execFileAsync = promisify(execFile);

/** How long the list of the machine's processes may take: the failure dialog waits for it. */
const PROCESS_LIST_MILLISECONDS = 10_000;

/** The machine's processes as a login terminal ends them: on Windows, where a terminal leaves a jump host's ssh behind. */
export function nodeProcessPort(platform: string): ProcessPort | undefined {
  return platform === 'win32'
    ? windowsProcessPort(
        async (program, parameters) =>
          (
            await execFileAsync(program, [...parameters], {
              timeout: PROCESS_LIST_MILLISECONDS,
            })
          ).stdout,
        processId => {
          process.kill(processId);
        },
      )
    : undefined;
}

/** Login terminals in the editor: one terminal per open, its output read through the terminal data event. */
export function loginTerminalsOf(
  editor: Pick<typeof vscode, 'window' | 'TerminalExitReason' | 'Uri'>,
  homeFolder: string,
  statusFiles: StatusFiles = NO_STATUS_FILES,
  processes?: ProcessPort,
  scheduler: Scheduler = HOST_SCHEDULER,
): LoginTerminals {
  return {
    open: (invocation, name, reveal) => {
      const stream = new TerminalStream();
      const statusFile = statusFiles.create();
      const target: {terminal: vscode.Terminal | undefined} = {
        terminal: undefined,
      };
      // The step ends once: at the close of the terminal, or earlier when the wrapper has written ssh's status and the
      // output has been quiet since, which does not wait for PowerShell and its console to end.
      const ending: {
        settled: boolean;
        written: number | undefined;
        cancelQuiet: (() => void) | undefined;
        watch: {dispose(): void};
      } = {
        settled: false,
        written: undefined,
        cancelQuiet: undefined,
        watch: NO_WATCH,
      };
      function quietAgain(): void {
        ending.cancelQuiet?.();
        ending.cancelQuiet = scheduler.setTimer(
          OUTPUT_QUIET_MILLISECONDS,
          () => {
            settle(ending.written, 'process', true);
          },
        );
      }
      const dataSubscription = editor.window.onDidWriteTerminalData(event => {
        if (event.terminal === target.terminal) {
          stream.write(event.data);
          if (ending.written !== undefined) {
            quietAgain();
          }
        }
      });
      const closeSubscription = editor.window.onDidCloseTerminal(closed => {
        if (closed !== target.terminal) {
          return;
        }
        const status = closed.exitStatus;
        const written =
          statusFile === undefined ? undefined : statusFiles.take(statusFile);
        settle(
          written ?? status?.code,
          status === undefined ? 'unknown' : reasonOf(editor, status.reason),
          false,
        );
      });
      function settle(
        code: number | undefined,
        reason: TerminalEnd['reason'],
        takeAfter: boolean,
      ): void {
        ending.settled = true;
        ending.cancelQuiet?.();
        stream.end(code, reason);
        ending.watch.dispose();
        dataSubscription.dispose();
        closeSubscription.dispose();
        // Last, so that a take that throws leaves nothing subscribed: the close that follows has nobody to tell.
        if (takeAfter && statusFile !== undefined) {
          statusFiles.take(statusFile);
        }
      }
      const command =
        statusFile === undefined
          ? NO_STATUS_FILES.wrap('', invocation)
          : statusFiles.wrap(statusFile, invocation);
      const created = editor.window.createTerminal({
        name,
        shellPath: command.shellPath,
        shellArgs: command.shellArgs,
        // A folder URI of the file scheme makes the terminal a local one, also in a window that is still connecting.
        cwd: editor.Uri.file(homeFolder),
        env: {...invocation.environment, ...command.environment},
        hideFromUser: !reveal,
      });
      target.terminal = created;
      if (statusFile !== undefined) {
        ending.watch = statusFiles.watch(statusFile, status => {
          if (!ending.settled) {
            ending.written = status;
            quietAgain();
          }
        });
      }
      if (reveal) {
        created.show(false);
      }
      let disposed = false;
      const recorded = recordedProcessesOf(processes);
      return {
        onOutput: listener => {
          stream.onOutput(listener);
        },
        onEnd: listener => {
          stream.onEnd(listener);
        },
        send: text => {
          created.sendText(text, false);
        },
        reveal: () => {
          created.show(false);
        },
        recordProcesses: () => {
          recorded.record(Promise.resolve(created.processId));
        },
        endRecorded: () => recorded.endAll(),
        dispose: () => {
          if (!disposed) {
            disposed = true;
            ending.cancelQuiet?.();
            ending.watch.dispose();
            // The terminal's process leads its own group on POSIX; the group ends with the terminal, so a ProxyJump's
            // recursion leaves no ssh process behind.
            const leader = Promise.resolve(created.processId);
            created.dispose();
            void leader.then(processId => {
              reapProcessGroup(processId);
            });
          }
        },
      };
    },
  };
}
