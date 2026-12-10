/**
 * @fileoverview script-machine: the machine the rows of a setup script's test run it on: a folder with a PATH of its
 * own, where the machine's programs are linked and the stand-ins for the rest are written, an apt folder, a release
 * file and a call log that the stand-ins write to.
 */

import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

/** A machine for one row: its apt folder, its release file, the logs folder and the call log. */
export interface Machine {
  base: string;
  aptFolder: string;
  release: string;
  logs: string;
  calls: string;
}

/** What one run of a script gave. */
export interface ScriptRun {
  status: number | null;
  output: string;
  calls: string[];
}

/**
 * A machine whose PATH holds the `programs` of this machine as they are and the `standIns`, each a bash script, whose
 * apt folder holds the files of `aptFiles` (`<base>` in a text stands for the machine's folder), and whose release
 * file holds `release`.
 */
export function buildMachine(
  prefix: string,
  programs: readonly string[],
  standIns: Readonly<Record<string, string>>,
  aptFiles: Readonly<Record<string, string>>,
  release: string,
): Machine {
  const base = mkdtempSync(path.join(tmpdir(), prefix));
  const binFolder = path.join(base, 'bin');
  mkdirSync(binFolder);
  for (const program of programs) {
    const found = spawnSync('bash', ['-c', `command -v ${program}`], {
      encoding: 'utf8',
    }).stdout.trim();
    symlinkSync(found, path.join(binFolder, program));
  }
  for (const [name, text] of Object.entries(standIns)) {
    writeFileSync(path.join(binFolder, name), `#!/bin/bash\n${text}\n`);
    chmodSync(path.join(binFolder, name), 0o755);
  }
  const aptFolder = path.join(base, 'apt');
  mkdirSync(path.join(aptFolder, 'sources.list.d'), {recursive: true});
  for (const [name, text] of Object.entries(aptFiles)) {
    writeFileSync(path.join(aptFolder, name), text.replaceAll('<base>', base));
  }
  writeFileSync(path.join(base, 'os-release'), release);
  mkdirSync(path.join(base, 'logs'));
  return {
    base,
    aptFolder,
    release: path.join(base, 'os-release'),
    logs: path.join(base, 'logs'),
    calls: path.join(base, 'calls.log'),
  };
}

/** Runs the bash script `script` with `parameters` on `machine`, with `environment` added to the stand-ins' own. */
export function runOnMachine(
  script: string,
  machine: Machine,
  environment: Readonly<Record<string, string>>,
  parameters: readonly string[] = [],
): ScriptRun {
  const outcome = spawnSync('bash', [script, ...parameters], {
    encoding: 'utf8',
    env: {
      PATH: path.join(machine.base, 'bin'),
      RUNNER_TEMP: machine.logs,
      STAND_IN_CALLS: machine.calls,
      ...environment,
    },
  });
  return {
    status: outcome.status,
    output: `${outcome.stdout}${outcome.stderr}`,
    calls: existsSync(machine.calls)
      ? readFileSync(machine.calls, 'utf8').trim().split('\n')
      : [],
  };
}

/** Removes the machine's folder. */
export function removeMachine(machine: Machine): void {
  rmSync(machine.base, {recursive: true, force: true});
}
