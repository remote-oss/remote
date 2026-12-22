# ADR-0018: A Windows-side program starts by an absolute path, never one found in the current folder

- Status: accepted on merge (athena, with proteus's design check of the PR that adds it)
- Date: 2026-12-09
- Deciders: athena and proteus, the architects
- Scope: every shipped package that starts a program on a Windows client (lib-helper, lib-host, lib-ssh, lib-wsl,
  remote-containers, remote-ssh, remote-wsl)
- Requirements: athena's review of #5273 (6271269622); daedalus's audit and design on #5275 (comment 7569686624);
  ADR-0009 (the dev container CLI as a spawned program)

## Context

On Windows, Node's `spawn` and `execFile` look up a program given by a bare name in the current folder *before*
`PATH`. libuv's `search_path` (`src/win/process.c`) says "If there's really only a filename, check the current
directory for file, then search all path directories", and Node issue 46264 shows a planted `notepad.exe` winning.
That current folder is the spawn's `cwd` option when one is given, and the process's own folder otherwise.

daedalus's audit (#5275) found no bare Windows-side spawn that runs before trust with a folder a repository controls,
because the editor sets each of its processes' folder to the application folder on Windows ([oss]
`src/bootstrap-node.ts`, `setupCurrentWorkingDirectory`). So this is hardening, not a fix of a live hole. The rule
still binds, because one spawn given a workspace folder as its `cwd`, or a future change of the editor's folder, would
make every bare name a planting point. The rule costs one function call per spawn.

## Decision

1. **Windows system programs** (`wsl.exe`, `wslconfig.exe`, `taskkill.exe`, `powershell.exe` and any other program
   shipped in the system folder) start by `<SystemRoot>\System32\…`. Windows PowerShell's path is
   `<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe`. `SystemRoot` comes from the process environment, and is
   `C:\Windows` when it isn't set. On Windows both functions read `SystemRoot` and `PATH` from the environment by name
   case-insensitively, since a copied environment may hold `Path` or `SYSTEMROOT`. One lib-host function, `systemProgramPath(name, environment)`, builds the path, and
   lib-wsl's own `systemProgramPath` folds into it.
   **The spec wins where it gives `SystemRoot` its own meaning** (amended 2026-12-10, daedalus on #5280). For the
   programs lib-wsl starts, Remote - WSL's F-6101 BR-11 (remote-oss/remote-wsl#17) says `wsl.exe` runs only from that
   folder, with "no other fallback location", and an unset `SystemRoot` means WSL isn't installed. So lib-wsl treats
   a `SystemRoot` that is unset or not absolute as `wslMissing` (7.E1), and calls `systemProgramPath` only when it's
   set and absolute, for the join, `Sysnative` and the case-insensitive read. Every other caller keeps the
   `C:\Windows` default.
2. **Other programs looked up on `PATH`** (`ssh`, `docker`, `git` and the like) go through one lib-host function,
   `programOnPath(name, environment)`:
   - it walks `PATH` only, skipping empty and relative entries, and never the current folder. Before the absolute
     test it strips one pair of surrounding double quotes from an entry, as libuv does, so a quoted entry is still
     searched. An entry's `%VAR%` isn't expanded, as libuv doesn't expand it;
   - it tries the name as given when it has an extension, otherwise `.com` and then `.exe` (libuv's order). It never
     uses `PATHEXT`: a `.cmd` or `.bat` can't start without a shell, and we never start one through a shell;
   - the caller spawns the absolute result, and a name that isn't found gives the caller's existing "not found"
     failure.
3. **A configured program** (a setting's value) is used as given only when it's absolute: a drive path (`C:\…`) or a
   UNC path (`\\server\…`). A relative value holding a separator (`.\ssh.exe`, `bin\ssh`) would resolve against the
   current folder, and a setting can come from a workspace. So it's refused with the caller's existing "not found"
   failure, and the log names the setting. A configured bare name goes through `programOnPath`.
4. **A tool we start that starts a program for us** gets that program's absolute path wherever the tool takes one.
   The dev container CLI gets `--docker-path` and `--docker-compose-path` (ADR-0009).
5. **A command line we send into a terminal** names the absolute program, quoted for that terminal's shell by the
   quoting the package already uses. In a PowerShell terminal it's run with the call operator,
   `& '<absolute path>' <arguments>`, since a quoted path alone is a string, and with arguments it's a parse error.
6. **Linux and macOS are unchanged.** `execvp` doesn't search the current folder unless `PATH` names it.

## Options considered

| Option | For | Against |
|---|---|---|
| A: absolute paths through two lib-host functions (chosen) | one place to get right; a guard can check every spawn | every spawn site changes once |
| B: a safe `cwd` on every spawn | no lookup code | the folder still wins for any spawn that needs a `cwd` of its own, and nothing checks it |
| C: set `NoDefaultCurrentDirectoryInExePath` | one line | libuv reads it from the spawning process's own environment (libuv issue 3888), and that process is the extension host every extension shares, so setting it changes their lookups too |

## Consequences

- #5273 starts PowerShell by its absolute path now and moves to `systemProgramPath` when that lands, which needs no new
  design check.
- #5275's audit list becomes the fix cards. Each changes its spawn sites to (1) to (5), with unit rows that give the
  absolute program.
- `PATH` lookups move from libuv into lib-host, so a program that is found by libuv today but not by `programOnPath`
  (a `.cmd` on `PATH`) shows up as "not found". None of today's programs is one.

## Check

A guard row, the source scan #5275 specifies, holds that every shipped spawn's program on Windows comes from
`systemProgramPath`, `programOnPath` or an absolute configured path. It also refuses `spawn`'s `shell: true` form,
`exec` and `execSync`, which look programs up through `cmd.exe` and the current folder whatever they're given. A unit row per function covers an empty
and a relative `PATH` entry, a planted file in the current folder that is never chosen, an unset `SystemRoot`, and
`.com` before `.exe`, a quoted `PATH` entry, a relative configured value refused, `Path` and `SYSTEMROOT` spelled otherwise, and a PowerShell terminal's
line starting with `& `.
