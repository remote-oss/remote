/**
 * @fileoverview The stand-ins of the `ssh-askpass` launches on a Windows client (F-2309): programs, built at the start of the
 * suite with the .NET Framework's own compiler, since `ssh` can start only a program as its askpass and the extension finds
 * only an `ssh.exe` as its client.
 */

import {existsSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

/** `text` as a C# verbatim string literal. */
function csharpString(text: string): string {
  return `@"${text.replaceAll('"', '""')}"`;
}

/**
 * The recorder on a Windows client: `ssh.exe` first on the `PATH`, which appends one JSON line with the variables of its
 * environment to `record` and then runs the real `ssh.exe` of the system with the very command line it was given (the
 * text after its own name, unparsed), on the same console, and ends with its status.
 */
export function windowsRecorderSource(record: string): string {
  return String.raw`using System;
using System.Diagnostics;
using System.IO;
using System.Text;
static class Recorder {
  static string Json(string text) {
    var builder = new StringBuilder("\"");
    foreach (char each in text) {
      if (each == '\\' || each == '"') { builder.Append('\\').Append(each); }
      else if (each < ' ') { builder.Append("\\u").Append(((int)each).ToString("x4")); }
      else { builder.Append(each); }
    }
    return builder.Append('"').ToString();
  }
  static string Variable(string name) {
    return Environment.GetEnvironmentVariable(name) ?? "<unset>";
  }
  static string Tail(string line) {
    int end = 0;
    if (line.StartsWith("\"")) { end = line.IndexOf('"', 1); end = end < 0 ? line.Length : end + 1; }
    else { end = line.IndexOf(' '); end = end < 0 ? line.Length : end; }
    return line.Substring(end).TrimStart();
  }
  static int Main(string[] args) {
    string tail = Tail(Environment.CommandLine);
    File.AppendAllText(${csharpString(record)}, "{\"arguments\":" + Json(string.Join(" ", args))
      + ",\"SSH_ASKPASS\":" + Json(Variable("SSH_ASKPASS"))
      + ",\"SSH_ASKPASS_REQUIRE\":" + Json(Variable("SSH_ASKPASS_REQUIRE"))
      + ",\"DISPLAY\":" + Json(Variable("DISPLAY"))
      + ",\"WAYLAND_DISPLAY\":" + Json(Variable("WAYLAND_DISPLAY")) + "}\n");
    var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "OpenSSH", "ssh.exe"), tail) { UseShellExecute = false };
    using (var process = Process.Start(info)) { process.WaitForExit(); return process.ExitCode; }
  }
}
`;
}

/**
 * The user's askpass program on a Windows client, `answer.exe`: it runs the answer program on Node.js with the question and
 * the two files, the question passed as an argument after the script so that the runtime never reads it as an option.
 */
export function windowsAnswerSource(
  runtime: string,
  script: string,
  calls: string,
  answers: string,
): string {
  return String.raw`using System;
using System.Diagnostics;
using System.Text;
static class Answer {
  static string Quote(string text) {
    if (text.Length == 0) return "\"\"";
    if (text.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return text;
    var builder = new StringBuilder("\"");
    int slashes = 0;
    foreach (char each in text) {
      if (each == '\\') { slashes++; }
      else if (each == '"') { builder.Append('\\', slashes * 2 + 1).Append('"'); slashes = 0; }
      else { builder.Append('\\', slashes).Append(each); slashes = 0; }
    }
    builder.Append('\\', slashes * 2).Append('"');
    return builder.ToString();
  }
  static int Main(string[] args) {
    string question = args.Length > 0 ? args[0] : "";
    var info = new ProcessStartInfo(${csharpString(runtime)},
      Quote(${csharpString(script)}) + " " + Quote(question) + " " + Quote(${csharpString(calls)}) + " " + Quote(${csharpString(answers)})) { UseShellExecute = false };
    using (var process = Process.Start(info)) { process.WaitForExit(); return process.ExitCode; }
  }
}
`;
}

/**
 * A program that runs `script` on Node.js `runtime` with the very command line it was given (the text after its own name,
 * unparsed) and the standard streams it has, and ends with the script's status: a host credential helper on a Windows host,
 * which the product starts without a shell and so finds only as an `.exe`.
 */
export function windowsRelaySource(runtime: string, script: string): string {
  return String.raw`using System;
using System.Diagnostics;
static class Relay {
  static int Main() {
    string line = Environment.CommandLine;
    int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    string tail = end <= 0 || end >= line.Length ? "" : line.Substring(end).TrimStart();
    var info = new ProcessStartInfo(${csharpString(runtime)}, "\"" + ${csharpString(script)} + "\" " + tail) { UseShellExecute = false };
    using (var process = Process.Start(info)) { process.WaitForExit(); return process.ExitCode; }
  }
}
`;
}

/**
 * An `ssh.exe` that cannot connect, for the extension to find as its client on a Windows client: it appends its name and
 * arguments to `record`, answers `-V` with a version line and `-G` with a host, a user and `port`, and for any other
 * run writes `ssh: connect to host h port 22: Connection Timed Out` to its error output and ends with status 255.
 */
export function windowsTimedOutClientSource(
  record: string,
  port: number,
): string {
  return String.raw`using System;
using System.IO;
static class TimedOut {
  static int Main(string[] args) {
    var lines = new System.Collections.Generic.List<string> { "invoked: " + Environment.GetCommandLineArgs()[0] };
    foreach (string each in args) { lines.Add("arg: " + each); }
    File.AppendAllLines(${csharpString(record)}, lines);
    if (args.Length > 0 && args[0] == "-V") {
      Console.WriteLine("OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2");
      return 0;
    }
    if (Array.IndexOf(args, "-G") >= 0) {
      Console.WriteLine("hostname 127.0.0.1");
      Console.WriteLine("user harness");
      Console.WriteLine("port ${String(port)}");
      return 0;
    }
    Console.Error.WriteLine("ssh: connect to host h port 22: Connection Timed Out");
    return 255;
  }
}
`;
}

/** Compiles `source` into the program `output` with the .NET Framework's compiler, which every Windows client has. */
export function compileWindowsProgram(source: string, output: string): void {
  const compiler = path.join(
    // windows-form: the Windows image's system folder when WINDIR is unset: the compiler is found there
    process.env.WINDIR ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  const file = `${output}.cs`;
  writeFileSync(file, source);
  const built = spawnSync(
    compiler,
    ['/nologo', '/target:exe', `/out:${output}`, file],
    {encoding: 'utf8'},
  );
  if (built.status !== 0 || !existsSync(output)) {
    throw new Error(
      `the compiler could not build ${output}: ${built.stdout}${built.stderr}`,
    );
  }
}
