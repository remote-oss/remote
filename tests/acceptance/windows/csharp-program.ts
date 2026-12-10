import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';

/**
 * @fileoverview What the C# programs of the Windows rows share: the quoting of an argument as the Windows command line
 * has it, and the compile with the C# compiler every Windows machine has, so the harness needs no other tool.
 */

/**
 * The `Quote` method of a C# 5 class that starts a process (needs `System`, `System.Text`): one argument as command-line
 * text, always in double quotes, which also keeps the runtime of Git's shell from expanding a `*`, `?` or `[` in it.
 */
export const QUOTE_METHOD = `  static string Quote(string argument) {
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
  }`;

/** Compiles C# `text` into `folder` (made when missing) as `<name>.cs` and `<program>`, and returns the program's path. */
export function compiledCsharp(
  folder: string,
  name: string,
  program: string,
  text: string,
): string {
  mkdirSync(folder, {recursive: true});
  const source = path.join(folder, `${name}.cs`);
  const output = path.join(folder, program);
  writeFileSync(source, text);
  const compiler = path.join(
    // windows-form: the Windows image's system folder when WINDIR is unset: the stand-in finds Windows tools there
    process.env.WINDIR ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  execFileSync(compiler, ['/nologo', '/optimize', `/out:${output}`, source]);
  return output;
}
