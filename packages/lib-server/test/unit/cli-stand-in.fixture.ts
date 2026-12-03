/**
 * @fileoverview The CLI stand-in and the parameters that place it: an archive that holds a stand-in CLI which prints its
 * ready line, records its environment and stays up, and the install step run over it.
 */

import {chmodSync, mkdirSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import type {ScriptParameters} from '../../src/index.ts';
import {type FakeHost, parametersFor, runScript, single} from './fake-host.ts';

/** The name of the CLI parameters' property, which the card fixes and is shorter than the identifier floor. */
export const CLI_PROPERTY = 'cli';

/** The CLI's name in the parameters, with the commit hash the log file's name carries. */
export const CLI_NAME =
  'codium-insiders-abc1230000000000000000000000000000000000';

/** The CLI stand-in: it prints its ready line unless told to fail, records its environment, and stays up. */
const STAND_IN_CLI = [
  '#!/bin/sh',
  'echo "$*" >"$CLI_ARGUMENTS"',
  'echo "${VSCODE_CLI_REQUIRE_TOKEN:-}" >"$CLI_TOKEN"',
  '[ -z "$CLI_PID_FILE" ] || echo $$ >"$CLI_PID_FILE"',
  '[ -z "$CLI_EXIT" ] || exit "$CLI_EXIT"',
  '[ -z "$CLI_NOISE" ] || echo "$CLI_NOISE"',
  '[ "$CLI_SILENT" = yes ] || echo "Listening on 127.0.0.1:${CLI_PORT:-41234}"',
  'sleep 20',
].join('\n');

/** The parameters of the CLI steps on `host`: the launcher's name, and the CLI's name and data folder. */
export function cliParameters(host: FakeHost): ScriptParameters {
  const parameters = parametersFor();
  parameters.launcher = 'codium-insiders';
  return {
    ...parameters,
    [CLI_PROPERTY]: {
      name: CLI_NAME,
      dataFolder: path.join(host.home, '.server-data', 'cli'),
    },
  };
}

/** An archive that holds the stand-in CLI as its one file. */
export function cliArchive(host: FakeHost, name = 'codium-insiders'): string {
  const folder = path.join(path.dirname(host.archive), 'cli-source');
  mkdirSync(folder, {recursive: true});
  writeFileSync(path.join(folder, name), `${STAND_IN_CLI}\n`);
  chmodSync(path.join(folder, name), 0o644);
  const archive = path.join(path.dirname(host.archive), 'cli.tar.gz');
  spawnSync('tar', ['-czf', archive, '-C', folder, name]);
  return archive;
}

/** The folder the bootstrap script keeps the CLI's data in on `host`. */
export function dataFolder(host: FakeHost): string {
  return path.join(host.home, '.server-data');
}

/** Installs the stand-in CLI on `host` from `archive`, or from a new archive of the stand-in, and gives the parameters. */
export function placed(host: FakeHost, archive?: string): ScriptParameters {
  const parameters = {
    ...cliParameters(host),
    archivePath: archive ?? cliArchive(host),
  };
  runScript(host, single('installCli'), parameters);
  return parameters;
}
