import {deepStrictEqual} from 'node:assert';
import {spawn, spawnSync} from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {buildSync} from 'esbuild';
import {movedCwdOf} from '../../src/cli/spawn-cwd.ts';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';

/** A folder that holds the bundled preload, and the fake `node-pty` copies the rows ask for; removed after. */
interface Scene {
  folder: string;
  preload: string;
  /**
   * Writes a fake `node-pty` under `parent`, whose `spawn()` gives `answer` (or the value of the JavaScript `source`),
   * and gives `parent`.
   */
  fakePty(parent: string, answer?: string, source?: string): string;
}

/** Bundles the preload into `folder` and gives its path. */
function bundledPreload(folder: string): string {
  const bundled = buildSync({
    entryPoints: [
      path.join(
        import.meta.dirname,
        '..',
        '..',
        'src',
        'programs',
        'cli-preload.ts',
      ),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const preload = path.join(folder, 'cli-preload.js');
  writeFileSync(preload, bundled.outputFiles[0]?.text ?? '');
  return preload;
}

function withScene(test: (scene: Scene) => void): void {
  const folder = mkdtempSync(path.join(tmpdir(), 'preload-'));
  try {
    const preload = bundledPreload(folder);
    test({
      folder,
      preload,
      fakePty: (parent, answer = 'fake', source) => {
        const modulePath = path.join(folder, parent, 'node-pty');
        mkdirSync(modulePath, {recursive: true});
        writeFileSync(
          path.join(modulePath, 'index.js'),
          `module.exports = {spawn: () => ${source ?? JSON.stringify(answer)}};`,
        );
        writeFileSync(
          path.join(modulePath, 'package.json'),
          '{"main":"index.js"}',
        );
        return path.join(folder, parent);
      },
    });
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** A dotted folder, a temporary folder and a module that makes a process read as Windows, all in `scene`. */
function windowsScene(scene: Scene): {
  dotted: string;
  temporary: string;
  platform: string;
} {
  const dotted = path.join(scene.folder, 'f412end.');
  mkdirSync(dotted);
  const temporary = path.join(scene.folder, 'temporary');
  mkdirSync(temporary);
  const platform = path.join(scene.folder, 'platform.js');
  writeFileSync(
    platform,
    "Object.defineProperty(process, 'platform', {value: 'win32'});",
  );
  return {dotted, temporary, platform};
}

/** Runs `script` under the preload with `environment` (NODE_PATH removed unless given), and gives its output. */
function underPreload(
  scene: Scene,
  script: string,
  environment: Record<string, string>,
): {stdout: string; marker: unknown; status: number | null; stderr: string} {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== 'NODE_PATH'),
  );
  const finished = spawnSync(
    process.execPath,
    ['--require', scene.preload, '-e', script],
    {
      env: {...inherited, ELECTRON_RUN_AS_NODE: '1', ...environment},
      encoding: 'utf8',
    },
  );
  const firstLine = finished.stderr.split('\n')[0] ?? '';
  return {
    stdout: finished.stdout.trim(),
    marker: JSON.parse(firstLine),
    status: finished.status,
    stderr: finished.stderr,
  };
}

/** The platforms the preload gives a pty on; elsewhere the rows that need one are skipped. */
const PTY_PLATFORMS: readonly string[] = ['linux', 'darwin'];

const LOADED_FROM_EDITOR = {
  marker: 'remote-oss-cli-preload',
  nodePty: {loaded: true, from: 'editor'},
};
const NOT_LOADED = {
  marker: 'remote-oss-cli-preload',
  nodePty: {loaded: false, from: 'none'},
};

function notLoadedWith(failures: readonly string[]): unknown {
  return {
    marker: 'remote-oss-cli-preload',
    nodePty: {loaded: false, from: 'none', failures},
  };
}

function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

function pause(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Starts a parent that runs the preloaded CLI in a group of its own, as the host does, and a child of that CLI, then
 * gives `check` the pids of the two. The parent ends once the CLI has written its pids when `parent` is `ends`, and
 * stays until killed when it is `stays`; it is killed after the check either way.
 */
async function withParent(
  parent: 'ends' | 'stays',
  check: (pids: number[]) => Promise<void>,
): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), 'preload-parent-'));
  const pidFile = path.join(folder, 'pids.json');
  const parentScript = path.join(folder, 'parent.js');
  try {
    const preload = bundledPreload(folder);
    // The CLI: a child of its own that waits, and its own wait.
    const script = path.join(folder, 'cli.js');
    writeFileSync(
      script,
      `const {spawn} = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);`,
    );
    writeFileSync(
      parentScript,
      `const {spawn} = require('node:child_process');
const {existsSync} = require('node:fs');
spawn(process.execPath, ['--require', ${JSON.stringify(preload)}, ${JSON.stringify(script)}], {detached: true, stdio: 'ignore'}).unref();
const wait = setInterval(() => { if (existsSync(${JSON.stringify(pidFile)}) && ${JSON.stringify(parent)} === 'ends') { clearInterval(wait); } }, 50);`,
    );
    const started = spawn(process.execPath, [parentScript], {stdio: 'ignore'});
    let pids: number[] = [];
    for (let attempt = 0; attempt < 100 && pids.length === 0; attempt += 1) {
      try {
        pids = JSON.parse(readFileSync(pidFile, 'utf8')) as number[];
      } catch {
        await pause(100);
      }
    }
    try {
      await check(pids);
    } finally {
      started.kill('SIGKILL');
    }
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

describe('the CLI preload (card containers-04)', () => {
  it('C3: a program started with the preload does not see ELECTRON_RUN_AS_NODE', () => {
    withScene(scene => {
      deepStrictEqual(
        underPreload(
          scene,
          'console.log(process.env.ELECTRON_RUN_AS_NODE ?? "absent")',
          {},
        ).stdout,
        'absent',
      );
    });
  });

  it('#4617: on Windows a spawn whose working directory ends in a dot runs from the temporary folder, and the preload says so once', () => {
    withScene(scene => {
      const {dotted, temporary, platform} = windowsScene(scene);
      const script = `const {spawn} = require('node:child_process');
let seen = '';
let closed = 0;
for (let count = 0; count < 2; count += 1) {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {cwd: ${JSON.stringify(dotted)}});
  child.stdout.on('data', data => { seen += data + ';'; });
  child.on('close', () => { closed += 1; if (closed === 2) { console.log(seen); } });
}`;
      const finished = spawnSync(
        process.execPath,
        ['--require', platform, '--require', scene.preload, '-e', script],
        {encoding: 'utf8', env: {...process.env, TEMP: temporary}},
      );
      const moved = finished.stderr
        .split('\n')
        .map(line => movedCwdOf(line))
        .filter(line => line !== undefined);
      deepStrictEqual(
        [finished.stdout.trim(), moved],
        [
          `${realpathSync(temporary)};${realpathSync(temporary)};`,
          [{folder: dotted, temporary}],
        ],
      );
    });
  });

  it('#4651: on Windows a git spawn in a dotted folder runs from the temporary folder with the ceiling added to the environment it was given', () => {
    withScene(scene => {
      const {dotted, temporary, platform} = windowsScene(scene);
      // A program that every host starts and the preload takes for git by its name: a copy of the Node executable.
      const gitProgram = path.join(
        scene.folder,
        process.platform === 'win32' ? 'git.exe' : 'git',
      );
      copyFileSync(process.execPath, gitProgram);
      const printed =
        'console.log(process.env.GIT_CEILING_DIRECTORIES + "|" + process.env.KEPT + "|" + process.cwd())';
      const script = `const child = require('node:child_process').spawn(${JSON.stringify(gitProgram)}, ['-e', ${JSON.stringify(printed)}], {cwd: ${JSON.stringify(dotted)}, env: {KEPT: 'kept'}});
child.stdout.on('data', data => process.stdout.write(data));`;
      const finished = spawnSync(
        process.execPath,
        ['--require', platform, '--require', scene.preload, '-e', script],
        {encoding: 'utf8', env: {...process.env, TEMP: temporary}},
      );
      deepStrictEqual(
        finished.stdout.trim(),
        `${path.win32.dirname(temporary)}|kept|${realpathSync(temporary)}`,
      );
    });
  });

  describePosixClientPaths('a working directory that is removed', () => {
    it('#4617: off Windows a spawn is passed on without reading the working directory, which a removed folder makes throw', () => {
      withScene(scene => {
        const removed = path.join(scene.folder, 'removed');
        mkdirSync(removed);
        const script = `process.chdir(${JSON.stringify(removed)});
  require('node:fs').rmdirSync(${JSON.stringify(removed)});
  const child = require('node:child_process').spawn(process.execPath, ['-e', '']);
  child.on('close', code => console.log('closed ' + code));`;
        const finished = spawnSync(
          process.execPath,
          ['--require', scene.preload, '-e', script],
          {encoding: 'utf8'},
        );
        deepStrictEqual(finished.stdout.trim(), 'closed 0');
      });
    });
  });

  it('ADR-0011: with the editor folder present, the CLI process resolves node-pty, and the marker says loaded from editor', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty('editor/node_modules.asar');
      const outcome = underPreload(
        scene,
        'console.log(require("node-pty").spawn())',
        {REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor])},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.marker],
        ['fake', LOADED_FROM_EDITOR],
      );
    });
  });

  it('F-0415 AC-31 (c31): a terminal of the loaded node-pty that exits 0 with SIGHUP reaches its listener as exit 0 with signal 0, and the preload writes the ptyHangup marker for it', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty(
        'editor/node_modules.asar',
        undefined,
        '({onExit: listener => { listener({exitCode: 0, signal: 1}); }})',
      );
      const outcome = underPreload(
        scene,
        'require("node-pty").spawn("/bin/sh", ["-c", "touch x"]).onExit(event => console.log(JSON.stringify(event)))',
        {REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor])},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.stderr.split('\n').slice(1, 2)],
        [
          JSON.stringify({exitCode: 0, signal: 0}),
          [
            JSON.stringify({
              marker: 'remote-oss-cli-preload',
              ptyHangup: {command: '/bin/sh -c touch x'},
            }),
          ],
        ],
      );
    });
  });

  it("ADR-0011: a child of the CLI sees neither REMOTE_OSS_EDITOR_MODULES nor a new NODE_PATH, and a NODE_PATH of the user's stays", function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty('editor/node_modules.asar');
      const script =
        'console.log(JSON.stringify([process.env.REMOTE_OSS_EDITOR_MODULES ?? "absent", process.env.NODE_PATH ?? "absent", process.env.ELECTRON_RUN_AS_NODE ?? "absent"]))';
      deepStrictEqual(
        [
          underPreload(scene, script, {
            REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]),
          }).stdout,
          underPreload(scene, script, {
            REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]),
            NODE_PATH: '/u/own',
          }).stdout,
        ],
        [
          JSON.stringify(['absent', 'absent', 'absent']),
          JSON.stringify(['absent', '/u/own', 'absent']),
        ],
      );
    });
  });

  it("ADR-0011: a NODE_PATH of the user's that holds node-pty is the copy the default resolution takes, and the marker says from default", function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty('editor/node_modules.asar', 'editor-copy');
      const own = scene.fakePty('own');
      const outcome = underPreload(
        scene,
        'console.log(require("node-pty").spawn())',
        {REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]), NODE_PATH: own},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.marker],
        [
          'fake',
          {
            marker: 'remote-oss-cli-preload',
            nodePty: {loaded: true, from: 'default'},
          },
        ],
      );
    });
  });

  it('card #4814: with a cache folder named the CLI process compiles into it, and neither it nor a child of the CLI sees REMOTE_OSS_COMPILE_CACHE or NODE_COMPILE_CACHE, nor a NODE_OPTIONS the host did not give', () => {
    withScene(scene => {
      const cache = path.join(scene.folder, 'compile-cache');
      const seen = underPreload(
        scene,
        "const {env} = process; console.log(JSON.stringify({dir: require('node:module').getCompileCacheDir(), cacheNames: ['REMOTE_OSS_COMPILE_CACHE', 'NODE_COMPILE_CACHE'].filter(name => name in env), options: env.NODE_OPTIONS ?? null}))",
        {REMOTE_OSS_COMPILE_CACHE: cache},
      );
      const reading = JSON.parse(seen.stdout) as {
        dir: string;
        cacheNames: string[];
        options: string | null;
      };
      deepStrictEqual(
        [path.dirname(reading.dir), reading.cacheNames, reading.options],
        [cache, [], process.env.NODE_OPTIONS ?? null],
      );
    });
  });

  it('card #4814: an empty cache folder name is no folder: the CLI process has no compile cache', () => {
    withScene(scene => {
      const seen = underPreload(
        scene,
        "console.log(String(require('node:module').getCompileCacheDir()))",
        {REMOTE_OSS_COMPILE_CACHE: ''},
      );
      deepStrictEqual(seen.stdout, 'undefined');
    });
  });

  it('card #4814: without a cache folder the CLI process has no compile cache', () => {
    withScene(scene => {
      const seen = underPreload(
        scene,
        "console.log(String(require('node:module').getCompileCacheDir()))",
        {},
      );
      deepStrictEqual(seen.stdout, 'undefined');
    });
  });

  it('ADR-0011: with the folder absent the marker says not loaded, and nothing else changes', () => {
    withScene(scene => {
      const outcome = underPreload(
        scene,
        'try { require("node-pty"); console.log("found"); } catch { console.log("missing"); }',
        {},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.marker],
        ['missing', NOT_LOADED],
      );
    });
  });

  it('ADR-0011: a folder whose node-pty cannot load gives not loaded', () => {
    withScene(scene => {
      const empty = path.join(scene.folder, 'empty');
      mkdirSync(empty);
      const outcome = underPreload(scene, 'console.log("ran")', {
        REMOTE_OSS_EDITOR_MODULES: JSON.stringify([empty]),
      });
      deepStrictEqual(
        [outcome.stdout, outcome.marker, outcome.status],
        [
          'ran',
          PTY_PLATFORMS.includes(process.platform)
            ? notLoadedWith([
                `${path.join(empty, 'node-pty')}: Cannot find module '${path.join(empty, 'node-pty')}'`,
              ])
            : NOT_LOADED,
          0,
        ],
      );
    });
  });

  it('ADR-0011 amendment 1: when the first folder has no node-pty, the next folder that has one is the copy the CLI resolves', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const archive = path.join(scene.folder, 'editor', 'node_modules.asar');
      mkdirSync(archive, {recursive: true});
      const unpacked = scene.fakePty('editor/node_modules', 'unpacked');
      const outcome = underPreload(
        scene,
        'console.log(require("node-pty").spawn())',
        {REMOTE_OSS_EDITOR_MODULES: JSON.stringify([archive, unpacked])},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.marker],
        ['unpacked', LOADED_FROM_EDITOR],
      );
    });
  });

  it('ADR-0011 amendment 5: a default copy that resolves but cannot load gives not loaded with its reason, and no editor copy', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty('editor/node_modules');
      const own = scene.fakePty('own', undefined, 'undefined');
      writeFileSync(
        path.join(own, 'node-pty', 'index.js'),
        'throw new Error("wrong ABI\\nstack");',
      );
      const outcome = underPreload(
        scene,
        'try { require("node-pty"); console.log("found"); } catch { console.log("missing"); }',
        {REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]), NODE_PATH: own},
      );
      deepStrictEqual(
        [outcome.stdout, outcome.marker],
        [
          'missing',
          notLoadedWith([
            `${path.join(realpathSync(own), 'node-pty', 'index.js')}: wrong ABI`,
          ]),
        ],
      );
    });
  });

  it('ADR-0011 amendment 5: without module.registerHooks the marker says not loaded and why', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty('editor/node_modules.asar');
      const withoutHooks = path.join(scene.folder, 'without-hooks.js');
      writeFileSync(
        withoutHooks,
        "Object.defineProperty(require('node:module'), 'registerHooks', {value: undefined});",
      );
      const finished = spawnSync(
        process.execPath,
        ['--require', withoutHooks, '--require', scene.preload, '-e', ''],
        {
          env: {
            ...process.env,
            REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]),
          },
          encoding: 'utf8',
        },
      );
      deepStrictEqual(
        JSON.parse(finished.stderr.split('\n')[0] ?? ''),
        notLoadedWith(['module.registerHooks is not available']),
      );
    });
  });

  it('ADR-0011 amendment 1: an editor list that is not a JSON list of folders names none', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const outcome = underPreload(scene, '', {
        REMOTE_OSS_EDITOR_MODULES: 'not json',
      });
      deepStrictEqual(outcome.marker, notLoadedWith([]));
    });
  });

  it('ADR-0011 amendment 4: on SIGWINCH each live terminal of the loaded node-pty takes the size the file holds, and a child of the CLI does not see REMOTE_OSS_TERMINAL_SIZE', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty(
        'editor/node_modules.asar',
        undefined,
        '({resize: (columns, rows) => console.log(`resize ${columns}x${rows}`), onExit: () => undefined})',
      );
      const sizeFile = path.join(scene.folder, 'size.json');
      writeFileSync(sizeFile, JSON.stringify({rows: 30, columns: 100}));
      const script = `require("node-pty").spawn();
console.log(process.env.REMOTE_OSS_TERMINAL_SIZE ?? "absent");
process.kill(process.pid, "SIGWINCH");
setTimeout(() => undefined, 100);`;
      const outcome = underPreload(scene, script, {
        REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]),
        REMOTE_OSS_TERMINAL_SIZE: sizeFile,
      });
      deepStrictEqual(outcome.stdout.split('\n'), ['absent', 'resize 100x30']);
    });
  });

  it('ADR-0011 amendment 4: a SIGWINCH with no readable size file resizes nothing', function () {
    if (!PTY_PLATFORMS.includes(process.platform)) {
      this.skip();
    }
    withScene(scene => {
      const editor = scene.fakePty(
        'editor/node_modules.asar',
        undefined,
        '({resize: () => console.log("resized"), onExit: () => undefined})',
      );
      const script = `require("node-pty").spawn();
process.kill(process.pid, "SIGWINCH");
setTimeout(() => console.log("done"), 100);`;
      const outcome = underPreload(scene, script, {
        REMOTE_OSS_EDITOR_MODULES: JSON.stringify([editor]),
        REMOTE_OSS_TERMINAL_SIZE: path.join(scene.folder, 'missing.json'),
      });
      deepStrictEqual(outcome.stdout, 'done');
    });
  });

  it('connect-120: a CLI whose parent is gone ends its whole process group, a child of it included', async function () {
    this.timeout(30_000);
    await withParent('ends', async pids => {
      let remaining = pids;
      for (
        let attempt = 0;
        attempt < 120 && remaining.length > 0;
        attempt += 1
      ) {
        await pause(100);
        remaining = remaining.filter(alive);
      }
      for (const processId of remaining) {
        process.kill(processId, 'SIGKILL');
      }
      deepStrictEqual([pids.length, remaining], [2, []]);
    });
  });

  it('connect-120: a CLI whose parent stays alive is not signalled, nor is a child of it', async function () {
    this.timeout(30_000);
    await withParent('stays', async pids => {
      await pause(3000);
      const remaining = pids.filter(alive);
      for (const processId of pids) {
        process.kill(processId, 'SIGKILL');
      }
      deepStrictEqual([pids.length, remaining], [2, pids]);
    });
  });
});
