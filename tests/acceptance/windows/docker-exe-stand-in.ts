import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * @fileoverview A `docker.exe` for `dev.containers.dockerPath` on Windows, where node cannot spawn the shell wrappers
 * the other platforms' rows write (an extensionless script gives ENOENT, a `.cmd` gives EINVAL). It records each call
 * with the time it came, and is steered by files next to it: `delay` holds seconds to wait before the call goes on,
 * `host` the DOCKER_HOST the real docker gets (a named pipe that does not exist makes every call fail as a stopped
 * engine's would), `config` the DOCKER_CONFIG it gets, `psfilter` a label filter that `docker ps` gets besides its own arguments, a file `broken` the same unreachable DOCKER_HOST for a call that names no
 * DOCKER_CONTEXT, and `real` the path of the real docker.exe. It is compiled with the C# compiler every Windows
 * machine has, so the harness needs no other tool.
 */

/** The wrapper's source: C# 5, the language the compiler of .NET Framework 4 understands. */
const SOURCE = `using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

static class StandIn {
  static string Quote(string argument) {
    if (argument.Length > 0 && argument.IndexOfAny(new char[] {' ', '\\t', '"'}) < 0) {
      return argument;
    }
    StringBuilder text = new StringBuilder("\\"");
    int slashes = 0;
    foreach (char each in argument) {
      if (each == '\\\\') {
        slashes++;
      } else if (each == '"') {
        text.Append('\\\\', slashes * 2 + 1).Append('"');
        slashes = 0;
      } else {
        text.Append('\\\\', slashes).Append(each);
        slashes = 0;
      }
    }
    return text.Append('\\\\', slashes * 2).Append('"').ToString();
  }

  static string Read(string folder, string name) {
    string file = Path.Combine(folder, name);
    return File.Exists(file) ? File.ReadAllText(file).Trim() : null;
  }

  static int Main(string[] arguments) {
    string folder = AppDomain.CurrentDomain.BaseDirectory;
    string[] quoted = Array.ConvertAll(arguments, new Converter<string, string>(Quote));
    string listing = Read(folder, "psfilter");
    if (listing != null && arguments.Length > 0 && arguments[0] == "ps") {
      string[] kept = new string[arguments.Length + 2];
      kept[0] = "ps";
      kept[1] = "--filter";
      kept[2] = listing;
      Array.Copy(arguments, 1, kept, 3, arguments.Length - 1);
      quoted = Array.ConvertAll(kept, new Converter<string, string>(Quote));
    }
    string joined = string.Join(" ", quoted);
    long now = (long) (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
    for (int attempt = 0; attempt < 10; attempt++) {
      try {
        using (FileStream stream = new FileStream(Path.Combine(folder, "calls"), FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) {
          byte[] bytes = Encoding.UTF8.GetBytes(now + " " + joined + "\\n");
          stream.Write(bytes, 0, bytes.Length);
        }
        break;
      } catch (IOException) {
        Thread.Sleep(20);
      }
    }
    string delay = Read(folder, "delay");
    if (delay != null) {
      Thread.Sleep((int) (double.Parse(delay, System.Globalization.CultureInfo.InvariantCulture) * 1000));
    }
    ProcessStartInfo start = new ProcessStartInfo(Read(folder, "real"), joined);
    start.UseShellExecute = false;
    string host = Read(folder, "host");
    if (host != null) {
      start.EnvironmentVariables["DOCKER_HOST"] = host;
    }
    string config = Read(folder, "config");
    if (config != null) {
      start.EnvironmentVariables["DOCKER_CONFIG"] = config;
    }
    if (File.Exists(Path.Combine(folder, "broken")) && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DOCKER_CONTEXT"))) {
      start.EnvironmentVariables["DOCKER_HOST"] = "npipe:////./pipe/remote-oss-no-daemon";
    }
    using (Process child = Process.Start(start)) {
      child.WaitForExit();
      return child.ExitCode;
    }
  }
}
`;

/** The names of the files that steer the stand-in. */
const STEERING = ['delay', 'host', 'config', 'psfilter'];

/** A call the stand-in recorded: when it came (milliseconds since the epoch) and its arguments, as one line. */
export interface RecordedCall {
  millis: number;
  text: string;
}

/** A compiled stand-in docker and what steers and records it. */
export interface DockerExeStandIn {
  /** The stand-in's path, for `dev.containers.dockerPath`. */
  program: string;
  /** Writes the steering files `files` names and removes the others; a value of undefined removes its file. */
  steer(files: Readonly<Record<string, string | undefined>>): void;
  /** The calls the stand-in got so far, oldest first. */
  calls(): RecordedCall[];
  /** Removes the stand-in's folder. */
  remove(): void;
}

/** Writes the steering files of `folder` as `files` says, and removes every other one. */
export function steerFolder(
  folder: string,
  files: Readonly<Record<string, string | undefined>>,
): void {
  for (const file of STEERING) {
    const text = files[file];
    if (text === undefined) {
      rmSync(path.join(folder, file), {force: true});
    } else {
      writeFileSync(path.join(folder, file), text);
    }
  }
}

/** The calls recorded in `folder`'s `calls` file; none when the stand-in was never run. */
export function callsIn(folder: string): RecordedCall[] {
  const file = path.join(folder, 'calls');
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const space = line.indexOf(' ');
      return {
        millis: Number(line.slice(0, space)),
        text: line.slice(space + 1),
      };
    });
}

/** The docker.exe found on the search path `searchPath`; it fails when there is none. */
export function realDockerExe(
  searchPath: string = process.env.PATH ?? '',
): string {
  const found = searchPath
    .split(';')
    .map(entry => path.join(entry, 'docker.exe'))
    .find(candidate => existsSync(candidate));
  if (found === undefined) {
    throw new Error(`no docker.exe on the PATH: ${searchPath}`);
  }
  return found;
}

/** Compiles C# `text` into `folder` (made when missing) as `<name>.cs` and `docker.exe`, and returns the exe's path. */
function compiled(folder: string, name: string, text: string): string {
  mkdirSync(folder, {recursive: true});
  const source = path.join(folder, `${name}.cs`);
  const program = path.join(folder, 'docker.exe');
  writeFileSync(source, text);
  const compiler = path.join(
    process.env.WINDIR ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  execFileSync(compiler, ['/nologo', '/optimize', `/out:${program}`, source]);
  return program;
}

/** The source of a docker that says the daemon is not there, as the Linux one of the rows does. */
const DAEMON_DOWN_SOURCE = `using System;

static class DaemonDown {
  static int Main() {
    Console.Error.WriteLine("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
    return 1;
  }
}
`;

/** A `docker.exe` in `folder` whose every call fails as a stopped engine's does; it needs no real docker. */
export function daemonDownExe(folder: string): string {
  return compiled(folder, 'daemon-down', DAEMON_DOWN_SOURCE);
}

/**
 * Compiles the stand-in into `folder` (made when missing) with the real docker.exe at `real`, and steers it with no
 * file: every call goes through at once to the real docker.
 */
export function dockerExeStandIn(
  folder: string,
  real: string = realDockerExe(),
): DockerExeStandIn {
  const program = compiled(folder, 'stand-in', SOURCE);
  writeFileSync(path.join(folder, 'real'), real);
  rmSync(path.join(folder, 'calls'), {force: true});
  return {
    program,
    steer: files => {
      steerFolder(folder, files);
    },
    calls: () => callsIn(folder),
    remove: () => {
      try {
        rmSync(folder, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 500,
        });
      } catch (error) {
        // The editor can still hold the exe; the run folder is removed with the run.
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
          throw error;
        }
      }
    },
  };
}
