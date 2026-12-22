/**
 * @fileoverview Runs inside the dev container CLI's own process, before its code. Two jobs: Electron reads
 * `ELECTRON_RUN_AS_NODE` once, at start, so the CLI's children must not inherit it; and the CLI's lifecycle commands
 * get a real terminal when the CLI can load `node-pty`, which the editor ships for its own terminal (ADR-0011). The
 * editor's copy is made resolvable to this process's `require` alone: no environment variable is set, so a lifecycle
 * command sees the editor's environment as before. The preload says what it loaded in one marker line on stderr.
 *
 * A terminal of that `node-pty` whose program ended with exit code 0 and SIGHUP, which the editor's copy sometimes reports
 * for a command that ran and succeeded, reads as a plain exit 0 (see `pty-hangup.ts`); each such read is one more
 * marker line on stderr, for the host to log.
 *
 * It keeps the CLI's compiled code in a cache folder the host names in `REMOTE_OSS_COMPILE_CACHE`, which the CLI's start
 * would otherwise compile again each time. The cache is switched on here, never through `NODE_COMPILE_CACHE` or
 * `NODE_OPTIONS`, which the CLI would pass on to the user's `initializeCommand`; a failure to keep it is silent.
 *
 * It answers the spawns of one program in the CLI's place, with no output and a successful exit, when the host names it
 * in `REMOTE_OSS_NO_ENGINE`: a read of a configuration before its folder is trusted must consult no engine, but the
 * CLI asks the Docker program it is given for the container of the folder even then.
 *
 * It also ends the CLI with its build when the extension host that started it is gone. On POSIX the CLI runs in a
 * process group of its own, so that the host can end the whole group on a cancellation, and on Windows the host ends
 * its process tree; a window that closes ends the host without telling the extension, and nothing else would end them
 * then.
 */

import childProcess from 'node:child_process';
import {readFileSync} from 'node:fs';
import module from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NODE_GROUP_SYSTEM} from 'lib-host';
import {editorModuleFolders} from '../cli/editor-modules.ts';
import {parentEnded, processRuns} from '../cli/parent-watch.ts';
import {readHangupAsSuccess} from '../cli/pty-hangup.ts';
import {followResizes, terminalSizeOf} from '../cli/pty-resize.ts';
import {movedCwdLine, movedSpawn} from '../cli/spawn-cwd.ts';

/** The marker line's name (ADR-0010 rule 1: a new family starts with `remote-oss-`). */
const MARKER = 'remote-oss-cli-preload';

/** The platforms measured with a pty (ADR-0011 decision 6): Linux by its acceptance rows, macOS by a probe run. */
const PTY_PLATFORMS = new Set(['linux', 'darwin']);

/** How often the CLI looks for the process that started it, in milliseconds. */
const PARENT_POLL_MILLISECONDS = 1000;

/** How long the group has to end after SIGTERM before it is killed, in milliseconds. */
const GROUP_GRACE_MILLISECONDS = 5000;

delete process.env.ELECTRON_RUN_AS_NODE;
/** Where the editor keeps `node-pty`: handed by the host, and removed so no child of the CLI sees it. */
const editorModules = process.env.REMOTE_OSS_EDITOR_MODULES;
delete process.env.REMOTE_OSS_EDITOR_MODULES;
/** Where the CLI's compiled code is cached, handed by the host and removed so no child of the CLI sees it. */
const compileCache = process.env.REMOTE_OSS_COMPILE_CACHE;
delete process.env.REMOTE_OSS_COMPILE_CACHE;
/** The program whose spawns are answered here, handed by the host and removed so no child of the CLI sees it. */
const noEngine = process.env.REMOTE_OSS_NO_ENGINE;
delete process.env.REMOTE_OSS_NO_ENGINE;
const terminalSizeFile = process.env.REMOTE_OSS_TERMINAL_SIZE;
delete process.env.REMOTE_OSS_TERMINAL_SIZE;

if (
  compileCache !== undefined &&
  compileCache !== '' &&
  typeof module.enableCompileCache === 'function'
) {
  // The CLI's bundle is compiled once per version: a failure to keep its cache leaves it compiled at each start.
  module.enableCompileCache(compileCache);
}

if (noEngine !== undefined && noEngine !== '') {
  const spawn = childProcess.spawn.bind(childProcess);
  // A process that ends at once with nothing to say stands for the program: the CLI reads its empty output as "none".
  const patched = ((command: string, ...rest: unknown[]) =>
    command === noEngine
      ? spawn(process.execPath, ['-e', ''], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
        })
      : (spawn as (...all: unknown[]) => unknown)(
          command,
          ...rest,
        )) as typeof childProcess.spawn;
  childProcess.spawn = patched;
}

{
  const spawn = childProcess.spawn.bind(childProcess);
  let announced = false;
  // On Windows, a spawn whose working directory Win32 can't represent runs from the temporary folder, and the first one says so; elsewhere the spawn is passed on without reading the current directory, which a removed folder makes throw.
  const moving = ((command: string, ...rest: unknown[]) => {
    if (process.platform !== 'win32') {
      return (spawn as (...all: unknown[]) => unknown)(command, ...rest);
    }
    const [programArguments, options] = Array.isArray(rest[0])
      ? [rest[0] as string[], rest[1]]
      : [[], rest[0]];
    const spawned = {
      command,
      programArguments,
      cwd: (options as {cwd?: string} | undefined)?.cwd ?? process.cwd(),
    };
    const moved = movedSpawn(spawned, process.platform, tmpdir());
    if (moved === spawned) {
      return (spawn as (...all: unknown[]) => unknown)(command, ...rest);
    }
    if (!announced) {
      announced = true;
      process.stderr.write(`${movedCwdLine(spawned.cwd, String(moved.cwd))}\n`);
    }
    const given = options as {env?: NodeJS.ProcessEnv} | undefined;
    return spawn(command, moved.programArguments, {
      ...given,
      cwd: moved.cwd,
      ...(moved.environment === undefined
        ? {}
        : {env: {...(given?.env ?? process.env), ...moved.environment}}),
    });
  }) as typeof childProcess.spawn;
  childProcess.spawn = moving;
}

/** The marker: whether `node-pty` loads in this process, and which copy did. */
function marker(
  loaded: boolean,
  from: 'default' | 'editor' | 'none',
  failures?: readonly string[],
): string {
  return `${JSON.stringify({marker: MARKER, nodePty: {loaded, from, ...(failures === undefined ? {} : {failures})}})}\n`;
}

/** The marker of a hangup read as success: the command as the CLI started it. */
function hangupMarker(command: string): string {
  return `${JSON.stringify({marker: MARKER, ptyHangup: {command}})}\n`;
}

interface PtyModule {
  spawn: (...spawnArguments: never[]) => unknown;
}

const preloadRequire = module.createRequire(__filename);

function requiredPty(file: string): PtyModule {
  return preloadRequire(file) as PtyModule;
}

function failureText(caught: unknown): string {
  return (
    (caught instanceof Error ? caught.message : String(caught)).split(
      '\n',
    )[0] ?? ''
  );
}

function sizeFromFile(file: string): ReturnType<typeof terminalSizeOf> {
  try {
    return terminalSizeOf(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function loadedPty(
  folders: readonly string[],
):
  | {loaded: PtyModule; from: 'default' | 'editor'}
  | {failures: readonly string[]} {
  let editorCopy: string | undefined;
  module.registerHooks({
    resolve: (specifier, context, nextResolve) => {
      if (specifier !== 'node-pty') {
        return nextResolve(specifier, context);
      }
      try {
        return nextResolve(specifier, context);
      } catch (caught) {
        if (editorCopy === undefined) {
          throw caught;
        }
        return nextResolve(editorCopy, context);
      }
    },
  });
  let defaultCopy: string | undefined;
  try {
    defaultCopy = preloadRequire.resolve('node-pty');
  } catch {
    defaultCopy = undefined;
  }
  if (defaultCopy !== undefined) {
    try {
      return {loaded: requiredPty(defaultCopy), from: 'default'};
    } catch (caught) {
      return {failures: [`${defaultCopy}: ${failureText(caught)}`]};
    }
  }
  const failures: string[] = [];
  for (const folder of folders) {
    const candidate = path.join(folder, 'node-pty');
    try {
      const loaded = requiredPty(candidate);
      editorCopy = candidate;
      return {loaded, from: 'editor'};
    } catch (caught) {
      failures.push(`${candidate}: ${failureText(caught)}`);
    }
  }
  return {failures};
}

if (editorModules === undefined || !PTY_PLATFORMS.has(process.platform)) {
  process.stderr.write(marker(false, 'none'));
} else if (typeof module.registerHooks !== 'function') {
  process.stderr.write(
    marker(false, 'none', ['module.registerHooks is not available']),
  );
} else {
  const outcome = loadedPty(editorModuleFolders(editorModules));
  if ('failures' in outcome) {
    process.stderr.write(marker(false, 'none', outcome.failures));
  } else {
    readHangupAsSuccess(outcome.loaded, command => {
      process.stderr.write(hangupMarker(command));
    });
    if (terminalSizeFile !== undefined && terminalSizeFile !== '') {
      followResizes(
        outcome.loaded,
        () => sizeFromFile(terminalSizeFile),
        listener => {
          process.on('SIGWINCH', listener);
        },
      );
    }
    process.stderr.write(marker(true, outcome.from));
  }
}

/** Signals the CLI's whole process group, or the CLI alone when it leads none; a group that is gone is not an error. */
function signalGroup(name: 'SIGTERM' | 'SIGKILL'): void {
  try {
    process.kill(-process.pid, name);
  } catch {
    try {
      process.kill(process.pid, name);
    } catch {
      // The process is already gone, which is what the signal was for.
    }
  }
}

const startedBy = process.ppid;
let ending = false;
setInterval(() => {
  if (
    ending ||
    !parentEnded(NODE_GROUP_SYSTEM.posix, startedBy, process.ppid, processRuns)
  ) {
    return;
  }
  ending = true;
  if (NODE_GROUP_SYSTEM.posix) {
    setTimeout(() => {
      signalGroup('SIGKILL');
    }, GROUP_GRACE_MILLISECONDS).unref();
    signalGroup('SIGTERM');
  } else {
    // Windows has no process groups: the CLI's process tree, the CLI included, is ended at once.
    NODE_GROUP_SYSTEM.killTree(process.pid);
  }
}, PARENT_POLL_MILLISECONDS).unref();
