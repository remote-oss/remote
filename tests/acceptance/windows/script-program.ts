import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {compiledCsharp, QUOTE_METHOD} from './csharp-program.ts';

/**
 * @fileoverview One program for `dev.containers.dockerPath` (or any other setting that names a program) from the text
 * of a shell script, on every client. Linux and macOS get the script itself. Windows starts neither an extensionless
 * script (ENOENT) nor a `.cmd` (EINVAL), so it gets a pair: the script as `<name>.sh` and `<name>.exe`, a copy of one
 * launcher compiled once per run, whose only work is to start the shell that `<name>.shell` names on `<name>.sh` with
 * the call's arguments, and to give back that shell's exit status. The launcher redirects nothing, so the shell's
 * output reaches the caller byte for byte.
 */

/** The launcher's source: C# 5, the language the compiler of .NET Framework 4 understands. */
export const LAUNCHER_SOURCE = `using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

static class Launcher {
${QUOTE_METHOD}

  static int Main(string[] arguments) {
    string program = Assembly.GetExecutingAssembly().Location;
    string stem = Path.Combine(Path.GetDirectoryName(program), Path.GetFileNameWithoutExtension(program));
    string shell = null;
    try {
      shell = File.ReadAllText(stem + ".shell").Trim();
      StringBuilder text = new StringBuilder(Quote((stem + ".sh").Replace('\\\\', '/')));
      foreach (string argument in arguments) {
        text.Append(' ').Append(Quote(argument));
      }
      ProcessStartInfo start = new ProcessStartInfo(shell, text.ToString());
      start.UseShellExecute = false;
      start.EnvironmentVariables["MSYS_NO_PATHCONV"] = "1";
      start.EnvironmentVariables["MSYS2_ARG_CONV_EXCL"] = "*";
      using (Process child = Process.Start(start)) {
        child.WaitForExit();
        return child.ExitCode;
      }
    } catch (Exception error) {
      if (!(error is IOException || error is UnauthorizedAccessException || error is ArgumentException || error is Win32Exception)) {
        throw;
      }
      Console.Error.WriteLine("the stand-in program has no shell to run: " + stem + ".shell holds " + (shell ?? "nothing") + ": " + error.Message.Replace("\\r", " ").Replace("\\n", " "));
      return 127;
    }
  }
}
`;

/** The launchers compiled so far, by the folder they were compiled in. */
const compiledLaunchers = new Map<string, string>();

/** The launcher compiled in the `script-launcher` folder of `folder`, the run's folder; compiled at the first call only. */
function launcherIn(folder: string): string {
  const known = compiledLaunchers.get(folder);
  if (known !== undefined && existsSync(known)) {
    return known;
  }
  const launcher = compiledCsharp(
    path.join(folder, 'script-launcher'),
    'launcher',
    'launcher.exe',
    LAUNCHER_SOURCE,
  );
  compiledLaunchers.set(folder, launcher);
  return launcher;
}

/** Where Git for Windows keeps its `sh.exe`, under the program folders `programFiles` names. */
export function shellCandidates(
  programFiles: readonly string[],
  searchPath: string,
): string[] {
  return [
    ...programFiles.flatMap(root => [
      path.win32.join(root, 'Git', 'bin', 'sh.exe'),
      path.win32.join(root, 'Git', 'usr', 'bin', 'sh.exe'),
    ]),
    ...searchPath
      .split(';')
      .filter(entry => entry !== '')
      .map(entry => path.win32.join(entry, 'sh.exe')),
  ];
}

/** The first of `candidates` that `exists`; it fails naming them all when there is none. */
export function firstShell(
  candidates: readonly string[],
  exists: (file: string) => boolean = existsSync,
): string {
  const found = candidates.find(exists);
  if (found === undefined) {
    throw new Error(
      `no sh.exe for the stand-in programs: ${candidates.join(', ')}`,
    );
  }
  return found;
}

/** What `scriptProgram` takes from the machine, so that a row can give others. */
export interface ScriptProgramHost {
  readonly platform: string;
  /** The launcher to copy for a program on win32; it is compiled in the run's folder by default. */
  readonly launcher: () => string;
  /** The `sh.exe` the launcher starts. */
  readonly shell: () => string;
}

const MACHINE: ScriptProgramHost = {
  platform: process.platform,
  launcher: () => launcherIn(process.env.HARNESS_RUN_FOLDER ?? tmpdir()),
  shell: () =>
    firstShell(
      shellCandidates(
        [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
          (root): root is string => root !== undefined && root !== '',
        ),
        process.env.PATH ?? '',
      ),
    ),
};

/**
 * A program named `name` in `folder` that runs the shell script `body`, and its path for a setting: the script itself
 * (mode 755) on Linux and macOS, and on Windows `<name>.exe` beside `<name>.sh` and `<name>.shell`. `body` is the text
 * after the `#!/bin/sh` line.
 */
export function scriptProgram(
  folder: string,
  name: string,
  body: string,
  host: ScriptProgramHost = MACHINE,
): string {
  mkdirSync(folder, {recursive: true});
  const text = `#!/bin/sh\n${body}\n`;
  const program = path.join(folder, name);
  if (host.platform !== 'win32') {
    writeFileSync(program, text);
    chmodSync(program, 0o755);
    return program;
  }
  writeFileSync(`${program}.sh`, text);
  writeFileSync(`${program}.shell`, host.shell());
  const launcher = host.launcher();
  const target = `${program}.exe`;
  try {
    copyFileSync(launcher, target);
  } catch (error) {
    const opens = (file: string, flags: string): string => {
      try {
        closeSync(openSync(file, flags));
        return 'opens';
      } catch (failure) {
        return String((failure as NodeJS.ErrnoException).code);
      }
    };
    const facts = `c5742 ${(error as NodeJS.ErrnoException).code}: source ${launcher} read ${opens(launcher, 'r')} write ${opens(launcher, 'r+')}; destination ${target} exists ${existsSync(target)} read ${opens(target, 'r')} write ${opens(target, 'r+')}`;
    console.log(facts);
    throw new Error(`${(error as Error).message} ${facts}`);
  }
  return target;
}

/**
 * `file` as the script text of a program can name it: the shell of Windows reads a backslash as an escape, so the path
 * there has forward slashes.
 */
export function shellPath(
  file: string,
  platform: string = process.platform,
): string {
  return platform === 'win32' ? file.replaceAll('\\', '/') : file;
}
