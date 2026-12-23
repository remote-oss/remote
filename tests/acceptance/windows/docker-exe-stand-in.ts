import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {scriptProgram} from './script-program.ts';

/**
 * @fileoverview A `docker` for `dev.containers.dockerPath` on Windows, made by the shared script launcher
 * (script-program.ts) from the shell text below, where node cannot spawn a script itself. It records each call with the
 * time it came, and is steered by files next to it: `delay` holds seconds to wait before the call goes on, `host` the
 * DOCKER_HOST the real docker gets (a named pipe that does not exist makes every call fail as a stopped engine's would),
 * `config` the DOCKER_CONFIG it gets, a file `broken` the same unreachable DOCKER_HOST for a call that names no
 * DOCKER_CONTEXT, a file `silent` makes a `version` call exit 1 with no output, a file `timed` keeps the stand-in from handing its
 * process over to the real docker so that it records when each call ended (file `ends`, one line per call: the time it
 * started, as `calls` has it, and the time it ended), and `real` the path of the real docker.exe.
 */

/** The stand-in's script text: the folder it is in is the folder of `$0`, the script's own path. */
const STAND_IN_BODY = `export MSYS2_ENV_CONV_EXCL=DOCKER_HOST:DOCKER_CONFIG
folder=$(dirname "$0")
started=$(date +%s%3N)
echo "$started $*" >>"$folder/calls"
echo "$started arrived=$DOCKER_HOST file=$(cat "$folder/host" 2>/dev/null)" >>"$folder/hosts"
if [ -f "$folder/silent" ] && [ "$1" = version ]; then echo "$started $(date +%s%3N)" >>"$folder/ends"; exit 1; fi
if [ -f "$folder/delay" ]; then sleep "$(cat "$folder/delay")"; fi
if [ -f "$folder/host" ]; then export DOCKER_HOST="$(cat "$folder/host")"; fi
if [ -f "$folder/config" ]; then export DOCKER_CONFIG="$(cat "$folder/config")"; fi
if [ -f "$folder/broken" ] && [ -z "$DOCKER_CONTEXT" ]; then export DOCKER_HOST=npipe:////./pipe/remote-oss-no-daemon; fi
if [ -f "$folder/timed" ]; then
  "$(cat "$folder/real")" "$@"
  code=$?
  echo "$started $(date +%s%3N)" >>"$folder/ends"
  exit $code
fi
exec "$(cat "$folder/real")" "$@"`;

/** The names of the files that steer the stand-in. */
const STEERING = ['delay', 'host', 'config', 'silent', 'timed'];

/** A call the stand-in recorded: when it came (milliseconds since the epoch) and its arguments, as one line. */
export interface RecordedCall {
  millis: number;
  text: string;
}

/** A call the stand-in recorded the end of: when it started, as its line in `calls` has it, and when it ended. */
export interface EndedCall {
  started: number;
  ended: number;
}

/** A compiled stand-in docker and what steers and records it. */
export interface DockerExeStandIn {
  /** The stand-in's path, for `dev.containers.dockerPath`. */
  program: string;
  /** Writes the steering files `files` names and removes the others; a value of undefined removes its file. */
  steer(files: Readonly<Record<string, string | undefined>>): void;
  /** The calls the stand-in got so far, oldest first. */
  calls(): RecordedCall[];
  /** For each call, oldest first, the DOCKER_HOST it arrived with and the address its `host` file held when it started. */
  hosts(): RecordedCall[];
  /** When the calls made while `timed` was steered started and ended (milliseconds since the epoch), in the order they ended. */
  ends(): EndedCall[];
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
  return recordedIn(folder, 'calls');
}

/** The lines of `folder`'s record `name`, each as the time it starts with and the rest; none when there is no such record. */
export function recordedIn(folder: string, name: string): RecordedCall[] {
  const file = path.join(folder, name);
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

/** The end times recorded in `folder`'s `ends` file; none when no timed call was made. */
export function endsIn(folder: string): EndedCall[] {
  const file = path.join(folder, 'ends');
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const [started = '', ended = ''] = line.split(' ');
      return {started: Number(started), ended: Number(ended)};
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

/**
 * Writes the stand-in into `folder` (made when missing) with the real docker.exe at `real`, and steers it with no
 * file: every call goes through at once to the real docker.
 */
export function dockerExeStandIn(
  folder: string,
  real: string = realDockerExe(),
): DockerExeStandIn {
  const program = scriptProgram(folder, 'docker', STAND_IN_BODY);
  writeFileSync(path.join(folder, 'real'), real);
  rmSync(path.join(folder, 'calls'), {force: true});
  rmSync(path.join(folder, 'hosts'), {force: true});
  rmSync(path.join(folder, 'ends'), {force: true});
  return {
    program,
    steer: files => {
      steerFolder(folder, files);
    },
    calls: () => callsIn(folder),
    hosts: () => recordedIn(folder, 'hosts'),
    ends: () => endsIn(folder),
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
