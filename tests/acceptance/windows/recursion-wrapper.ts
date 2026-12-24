import {chmodSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {compiledCsharp, QUOTE_METHOD} from './csharp-program.ts';

/**
 * @fileoverview The `ssh` that the ProxyJump recursion rows name in `remote.SSH.path` (F-2310 AC-32): it keeps one file
 * for each ssh it starts in a folder of the run, and past a number of starts it either fails as a full process table
 * would or holds as a stuck ProxyCommand does; until then it runs the real ssh, so that each hop the real ssh starts is
 * the wrapper again. On Linux and macOS it is a bash script that puts its own folder first on the search path, where
 * ssh finds the program of a hop, and replaces itself with the real ssh named `ssh`. Windows OpenSSH starts a hop as
 * its own argv[0] instead, so there the wrapper is `ssh.exe`, compiled from `WRAPPER_SOURCE`, which starts the real
 * ssh.exe with the wrapper's own path as argv[0], lets it inherit stdin, stdout and stderr, and gives back its exit
 * code; `ssh.wrapper` beside it holds the real ssh, the folder of starts, the number and what it does past it.
 */

/** The wrapper a row writes. */
export interface RecursionWrapper {
  /** The folder the wrapper is written in. */
  readonly folder: string;
  /** The folder that holds one file for each ssh the wrapper started. */
  readonly starts: string;
  /** The real ssh. */
  readonly real: string;
  /** How many starts the wrapper lets through. */
  readonly limit: number;
  /** What the wrapper does once the starts folder holds `limit` files. */
  readonly past: 'fail' | 'hold';
  /** The name of the held process on Linux and macOS, after `ssh-`, for a reader of the process table. */
  readonly marker: string;
}

/** What `recursionWrapper` takes from the machine, so that a row can give others. */
export interface WrapperHost {
  readonly platform: string;
  /** Compiles `WRAPPER_SOURCE` into `folder` as `ssh.exe` and gives its path. */
  readonly compile: (folder: string) => string;
}

/** The line a start past the limit writes to stderr when it fails, as a full process table makes ssh write. */
export const FULL_TABLE = 'fork: Resource temporarily unavailable';

/** The status a start past the limit ends with when it fails, ssh's own for a failed connect. */
export const FULL_TABLE_STATUS = 255;

/** How long a start past the limit holds, in seconds, when it holds. */
const HOLD_SECONDS = 600;

/** The Windows wrapper's source: C# 5, the language the compiler of .NET Framework 4 understands. */
export const WRAPPER_SOURCE = `using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Wrapper {
${QUOTE_METHOD}

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int Size;
    public string Reserved;
    public string Desktop;
    public string Title;
    public int Left;
    public int Top;
    public int Width;
    public int Height;
    public int Columns;
    public int Rows;
    public int Fill;
    public int Flags;
    public short Show;
    public short ExtraSize;
    public IntPtr Extra;
    public IntPtr Input;
    public IntPtr Output;
    public IntPtr Error;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInformation {
    public IntPtr Process;
    public IntPtr Thread;
    public int ProcessId;
    public int ThreadId;
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processAttributes,
    IntPtr threadAttributes, bool inheritHandles, int flags, IntPtr environment, string folder,
    ref StartupInfo startup, out ProcessInformation started);

  [DllImport("kernel32.dll")]
  static extern int WaitForSingleObject(IntPtr handle, int milliseconds);

  [DllImport("kernel32.dll")]
  static extern bool GetExitCodeProcess(IntPtr process, out int status);

  static int Main(string[] arguments) {
    string program = Assembly.GetExecutingAssembly().Location;
    string[] settings = File.ReadAllLines(Path.ChangeExtension(program, ".wrapper"));
    string real = settings[0];
    string starts = settings[1];
    if (Directory.GetFiles(starts).Length >= int.Parse(settings[2])) {
      if (settings[3] == "hold") {
        Thread.Sleep(${String(HOLD_SECONDS * 1000)});
        return 0;
      }
      Console.Error.WriteLine("${FULL_TABLE}");
      return ${String(FULL_TABLE_STATUS)};
    }
    File.WriteAllText(Path.Combine(starts, Process.GetCurrentProcess().Id.ToString()), "");
    StringBuilder line = new StringBuilder(Quote(program));
    foreach (string argument in arguments) {
      line.Append(' ').Append(Quote(argument));
    }
    StartupInfo startup = new StartupInfo();
    startup.Size = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInformation started;
    if (!CreateProcess(real, line, IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref startup, out started)) {
      Console.Error.WriteLine("the wrapper could not start " + real + ": " + new Win32Exception().Message);
      return 127;
    }
    WaitForSingleObject(started.Process, -1);
    int status;
    GetExitCodeProcess(started.Process, out status);
    return status;
  }
}
`;

const MACHINE: WrapperHost = {
  platform: process.platform,
  compile: folder => compiledCsharp(folder, 'ssh', 'ssh.exe', WRAPPER_SOURCE),
};

/** The bash script of the wrapper on Linux and macOS. */
function wrapperScript(wrapper: RecursionWrapper): string {
  const pastLimit =
    wrapper.past === 'hold'
      ? `trap "" HUP TERM; exec -a "ssh-${wrapper.marker}" sleep ${String(HOLD_SECONDS)}`
      : `echo "${FULL_TABLE}" >&2; exit ${String(FULL_TABLE_STATUS)}`;
  return [
    '#!/bin/bash',
    `PATH="${wrapper.folder}:$PATH"; export PATH`,
    `started=$(ls "${wrapper.starts}" | wc -l)`,
    `if [ "$started" -ge ${String(wrapper.limit)} ]; then ${pastLimit}; fi`,
    `: > "${wrapper.starts}/$$"`,
    `exec -a ssh "${wrapper.real}" "$@"`,
    '',
  ].join('\n');
}

/** Writes `wrapper` and gives the path for `remote.SSH.path`: `<folder>/ssh`, and `<folder>/ssh.exe` on Windows. */
export function recursionWrapper(
  wrapper: RecursionWrapper,
  host: WrapperHost = MACHINE,
): string {
  mkdirSync(wrapper.folder, {recursive: true});
  if (host.platform !== 'win32') {
    const script = path.join(wrapper.folder, 'ssh');
    writeFileSync(script, wrapperScript(wrapper));
    chmodSync(script, 0o755);
    return script;
  }
  const program = host.compile(wrapper.folder);
  writeFileSync(
    path.join(wrapper.folder, 'ssh.wrapper'),
    [
      wrapper.real,
      wrapper.starts,
      String(wrapper.limit),
      wrapper.past,
      '',
    ].join('\r\n'),
  );
  return program;
}
