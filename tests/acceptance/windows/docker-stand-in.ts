/**
 * @fileoverview The stand-in `docker` of the rows that steer how the daemon answers the Dev Containers extension's
 * checks: a program for `dev.containers.dockerPath` whose version queries answer as the files of its state folder say.
 */

import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {variable} from './harness.ts';
import {scriptProgram, shellPath} from './script-program.ts';

/** What a stand-in docker gives the row that made it. */
export interface DockerStandIn {
  program: string;
  steer(files: Readonly<Record<string, string | undefined>>): void;
  versionCalls(): number;
  /** From the start of the first call at or after `since` to the end of the last call `delay-versions` held, in epoch milliseconds; none before one was held. */
  heldSpan(since: number): {startedAt: number; endedAt: number} | undefined;
  remove(): void;
}

/** The lines of `file` in `state`, each split on spaces into numbers. */
function numbersOf(state: string, file: string): number[][] {
  return readFileSync(path.join(state, file), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.split(' ').map(Number));
}

/**
 * A `docker` for `dev.containers.dockerPath` whose version queries answer as the files of its state folder, `<run
 * folder>/<stateName>`, say: after the seconds `delay` holds, and with the daemon's error when `down` exists (every
 * version query) or `down-resolve` exists (the plain `docker version` of the resolve-time check alone). `down-zero`
 * answers the first check's structured query as a client with no daemon does, but exits 0; `up-failing` answers it as
 * the real daemon does, but exits 1. The seconds `delay-versions` holds delay `docker --version` and every `docker
 * version`, which `heldSpan` then times from the first call after a given moment. Every other call goes to the real docker.
 */
export function standInDocker(stateName: string): DockerStandIn {
  const state = path.join(variable('HARNESS_RUN_FOLDER'), stateName);
  mkdirSync(state, {recursive: true});
  const error =
    'failed to connect to the docker API at unix:///var/run/remote-oss-none.sock';
  const program = scriptProgram(
    state,
    'docker',
    `state=${shellPath(state)}
now() { perl -MTime::HiRes=time -e 'printf "%d", time*1000' 2>/dev/null || echo $(( $(date +%s) * 1000 )); }
echo "$(now)" >> "$state/starts"
if { [ "$1" = --version ] || [ "$1" = version ]; } && [ -f "$state/delay-versions" ]; then
  began=$(now)
  sleep "$(cat "$state/delay-versions")"
  echo "$began $(now)" >> "$state/spans"
fi
if [ "$1" = version ]; then
  echo version >> "$state/calls"
  if [ -f "$state/delay" ]; then sleep "$(cat "$state/delay")"; fi
  if [ -f "$state/down" ] || { [ -f "$state/down-resolve" ] && [ $# -eq 1 ]; }; then
    echo '${error}' >&2
    exit 1
  fi
  if [ $# -eq 3 ] && [ -f "$state/down-zero" ]; then
    DOCKER_HOST=unix:///var/run/remote-oss-none.sock docker "$@"
    exit 0
  fi
  if [ $# -eq 3 ] && [ -f "$state/up-failing" ]; then
    docker "$@"
    exit 1
  fi
fi
exec docker "$@"`,
  );
  return {
    program,
    steer: files => {
      for (const file of [
        'calls',
        'delay',
        'delay-versions',
        'spans',
        'starts',
        'down',
        'down-resolve',
        'down-zero',
        'up-failing',
      ]) {
        const text = files[file];
        if (text === undefined) {
          rmSync(path.join(state, file), {force: true});
        } else {
          writeFileSync(path.join(state, file), text);
        }
      }
    },
    versionCalls: () => {
      try {
        return readFileSync(path.join(state, 'calls'), 'utf8')
          .split('\n')
          .filter(line => line !== '').length;
      } catch {
        return 0;
      }
    },
    heldSpan: since => {
      try {
        const started = numbersOf(state, 'starts')
          .map(([began]) => began ?? 0)
          .filter(began => began >= since);
        const ended = numbersOf(state, 'spans').map(([, over]) => over ?? 0);
        return started.length === 0 || ended.length === 0
          ? undefined
          : {startedAt: Math.min(...started), endedAt: Math.max(...ended)};
      } catch {
        return undefined;
      }
    },
    remove: () => {
      rmSync(state, {recursive: true, force: true});
    },
  };
}
