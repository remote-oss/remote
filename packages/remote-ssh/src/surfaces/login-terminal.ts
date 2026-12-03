/**
 * @fileoverview Login terminals in the editor: each open creates one terminal that runs the invocation, reads its output
 * through the terminal data event as plain text, and tells how it ended. The one module of the login terminal that
 * touches `vscode`, and only for its types: the editor is a value it is given.
 */

import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type * as vscode from 'vscode';
import {reapProcessGroup} from 'lib-host';
import {
  type Invocation,
  type LoginTerminals,
  type TerminalEnd,
  TerminalStream,
} from 'lib-ssh';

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

/** The files that carry the status of a login terminal's ssh, and the wrapper that writes it. */
export interface StatusFiles {
  /** A new file's path in a folder that only this user can reach. */
  create(): string | undefined;
  /** The status written to `file`, none when nothing was; the file is gone after. */
  take(file: string): number | undefined;
  /** The process that runs `invocation` and writes its exit status to `file`, then exits 0. */
  wrap(file: string, invocation: Invocation): TerminalCommand;
}

/** No status files: ssh is the terminal's own process. */
const NO_STATUS_FILES: StatusFiles = {
  create: () => undefined,
  take: () => undefined,
  wrap: (file, invocation) => ({
    shellPath: invocation.program,
    shellArgs: invocation.arguments,
    environment: {},
  }),
};

/** The editor's runtime and the bundled program that it runs as Node.js where there is no POSIX shell. */
export interface NodeWrapper {
  runtime: string;
  program: string;
}

/**
 * Status files in private folders of the machine's temporary folder. The wrapper is a POSIX shell, and on Windows,
 * which has none that ssh's arguments could pass through unparsed, the bundled program on the editor's own runtime.
 */
export function nodeStatusFiles(
  platform: string,
  wrapper: NodeWrapper,
): StatusFiles {
  return {
    create: () =>
      join(mkdtempSync(join(tmpdir(), 'remote-oss-login-')), 'status'),
    take: file => {
      let status: number | undefined;
      try {
        const written = Number.parseInt(readFileSync(file, 'utf8'), 10);
        status = Number.isNaN(written) ? undefined : written;
      } catch {
        status = undefined;
      }
      rmSync(dirname(file), {recursive: true, force: true});
      return status;
    },
    wrap: (file, invocation) =>
      platform === 'win32'
        ? {
            shellPath: wrapper.runtime,
            shellArgs: [
              wrapper.program,
              file,
              invocation.program,
              ...invocation.arguments,
            ],
            environment: {ELECTRON_RUN_AS_NODE: '1'},
          }
        : {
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
          },
  };
}

/** Login terminals in the editor: one terminal per open, its output read through the terminal data event. */
export function loginTerminalsOf(
  editor: Pick<typeof vscode, 'window' | 'TerminalExitReason' | 'Uri'>,
  homeFolder: string,
  statusFiles: StatusFiles = NO_STATUS_FILES,
): LoginTerminals {
  return {
    open: (invocation, name, reveal) => {
      const stream = new TerminalStream();
      const statusFile = statusFiles.create();
      const target: {terminal: vscode.Terminal | undefined} = {
        terminal: undefined,
      };
      const dataSubscription = editor.window.onDidWriteTerminalData(event => {
        if (event.terminal === target.terminal) {
          stream.write(event.data);
        }
      });
      const closeSubscription = editor.window.onDidCloseTerminal(closed => {
        if (closed !== target.terminal) {
          return;
        }
        const status = closed.exitStatus;
        const written =
          statusFile === undefined ? undefined : statusFiles.take(statusFile);
        stream.end(
          written ?? status?.code,
          status === undefined ? 'unknown' : reasonOf(editor, status.reason),
        );
        dataSubscription.dispose();
        closeSubscription.dispose();
      });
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
      if (reveal) {
        created.show(false);
      }
      let disposed = false;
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
        dispose: () => {
          if (!disposed) {
            disposed = true;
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
