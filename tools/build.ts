/**
 * @fileoverview build: bundles each package's entry point with esbuild (ADR-0002, decision 3).
 *
 *     node tools/build.ts                  every package in packages/
 *     node tools/build.ts remote-ssh ...   the named package folders
 *
 * A package without an entry point is skipped. A package may ship files of a dependency unchanged (`COPIED_FILES`). Each `src/programs/<name>.ts` of a package is bundled on its own into
 * `dist/<name>.js`: a program that runs outside the editor, so nothing in it may import `vscode`. Types are checked
 * by `pnpm typecheck`, not here. A package's `src/web-extension.ts` is bundled for the web extension host into
 * `dist/web/extension.js`; nothing in it may import a `node:` module. A package may ship a service's program as one
 * of its own (`SHIPPED_SERVICES`): the service's entry is bundled into the package with no native addon, and the
 * licence and notice files of every npm package in that bundle are written beside it.
 */

import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {build, type Plugin} from 'esbuild';
import {NODE_TARGET} from './editor-floor.ts';
import {checkStringTables, type TranslatedFiles} from './string-tables.ts';
import {
  isMainModule,
  messageOf,
  packageFolders,
  REPOSITORY_ROOT,
} from './repository.ts';

/** Where a package keeps its entry point; the manifest's `main` points at BUNDLE_PATH once the design adds it. */
const ENTRY_PATH = 'src/extension.ts';

/** Where a package's bundle goes. */
const BUNDLE_PATH = 'dist/extension.js';

/**
 * The fields of a dependency's package.json that name its entry, in order. The ES module build comes before `main`
 * because `jsonc-parser`'s `main` is a UMD file that requires its parts with a `require` it is handed, which esbuild
 * cannot follow: a bundle of it would fail to load.
 */
const MAIN_FIELDS = ['module', 'main'];

/** Where a package keeps the entry point for the web extension host, and where its bundle goes. */
const WEB_ENTRY_PATH = 'src/web-extension.ts';

const WEB_BUNDLE_PATH = 'dist/web/extension.js';

/** Files a package ships unchanged from a dependency: the dependency, the files by relative path, and where they go. */
export interface CopiedFiles {
  from: string;
  files: readonly string[];
  into: string;
  /**
   * The list of the sha256 of the shipped files that the package carries: the file it is written to, and the package's
   * own built files that are listed with them, each under the name a host gives it.
   */
  hashes?: {into: string; built: Readonly<Record<string, string>>};
}

/** The packages that ship files of a dependency byte for byte, which esbuild never bundles or touches. */
export const COPIED_FILES: Readonly<Record<string, CopiedFiles>> = {
  'remote-containers': {
    from: '@devcontainers/cli',
    files: [
      'devcontainer.js',
      'dist/spec-node/devContainersSpecCLI.js',
      'scripts/updateUID.Dockerfile',
      'LICENSE.txt',
      'ThirdPartyNotices.txt',
    ],
    into: 'dist/devcontainers-cli',
    hashes: {
      into: 'dist/cli-hashes.json',
      built: {
        'cli-preload.js': 'dist/cli-preload.js',
        'helper-launcher.js': 'dist/helper-launcher.js',
        'shutdown-helper.js': 'dist/shutdown-helper.js',
      },
    },
  },
};

/** A service's program a package ships: the service, its entry, and where its bundle and its notices go. */
export interface ShippedService {
  service: string;
  entry: string;
  bundle: string;
  notices: string;
}

/** The packages that ship a service's program as one of their own. */
export const SHIPPED_SERVICES: Readonly<Record<string, ShippedService>> = {
  'remote-server': {
    service: 'tunnel-proxy',
    entry: 'src/main.ts',
    bundle: 'dist/proxy.js',
    notices: 'dist/proxy-notices.txt',
  },
};

/**
 * The pure JavaScript RSA library the ssh library loads, guarded, only on a runtime with no built-in RSA key
 * generation, which the editor's runtime has. It stays out of the bundle.
 */
const OPTIONAL_REQUIRES = ['node-rsa'];

/**
 * The modules a shipped service's dependencies require unguarded that load a native addon when one is built and their
 * own JavaScript fallback otherwise. The bundle takes the fallback, so it holds no native addon and needs no module
 * beside it.
 */
const FALLBACK_MODULES = /^(bufferutil|utf-8-validate)$/;

/** Resolves each of the fallback modules to its fallback file, from the folder of the package that requires it. */
const FALLBACK_PLUGIN: Plugin = {
  name: 'fallback-modules',
  setup(plugins) {
    plugins.onResolve(
      {filter: FALLBACK_MODULES},
      ({path: name, resolveDir, kind}) =>
        plugins.resolve(`${name}/fallback.js`, {resolveDir, kind}),
    );
  },
};

/**
 * The licence texts of the bundled packages that ship no licence file of their own, by exact package name, from
 * `tools/licence-texts/`: each the licence its source repository carries at a recorded commit.
 */
const LICENCE_TEXTS: Readonly<Record<string, string>> = {
  '@microsoft/dev-tunnels-connections': 'dev-tunnels.txt',
  '@microsoft/dev-tunnels-contracts': 'dev-tunnels.txt',
  '@microsoft/dev-tunnels-management': 'dev-tunnels.txt',
  '@microsoft/dev-tunnels-ssh': 'dev-tunnels-ssh.txt',
  '@microsoft/dev-tunnels-ssh-tcp': 'dev-tunnels-ssh.txt',
  'agent-base': 'agent-base.txt',
  'https-proxy-agent': 'https-proxy-agent.txt',
};

/** The licence and notice files of a package folder. */
const NOTICE_FILE = /^(licen[cs]e|notice|copying)(\.(md|txt))?$/i;

/** The folder of the npm package an input of a bundle comes from, or none for one of the workspace's own. */
function packageFolderOf(input: string): string | undefined {
  const marker = 'node_modules/';
  const found = input.lastIndexOf(marker);
  if (found < 0) {
    return undefined;
  }
  const rest = input.slice(found + marker.length).split('/');
  const depth = rest[0]?.startsWith('@') === true ? 2 : 1;
  return input.slice(0, found + marker.length) + rest.slice(0, depth).join('/');
}

/** The notices of the npm packages among `inputs`: each package by name and version, with its files whole. */
function noticesOf(root: string, inputs: readonly string[]): string {
  const folders = [
    ...new Set(inputs.flatMap(input => packageFolderOf(input) ?? [])),
  ].sort();
  return folders
    .map(folder => {
      const directory = path.join(root, folder);
      const manifest = JSON.parse(
        readFileSync(path.join(directory, 'package.json'), 'utf8'),
      ) as {name?: string; version?: string};
      const files = readdirSync(directory)
        .filter(name => NOTICE_FILE.test(name))
        .map(name => path.join(directory, name))
        .sort();
      const kept = LICENCE_TEXTS[String(manifest.name)];
      if (files.length === 0 && kept !== undefined) {
        files.push(path.join(root, 'tools', 'licence-texts', kept));
      }
      if (files.length === 0) {
        throw new Error(`${folder}: no licence file to carry`);
      }
      const texts = files.map(file => readFileSync(file, 'utf8').trimEnd());
      return [
        `${String(manifest.name)} ${String(manifest.version)}`,
        ...texts,
      ].join('\n\n');
    })
    .join('\n\n---\n\n');
}

/** Bundles `shipped` into the package at `directory`, refusing a native addon, and writes its notices. */
async function buildShippedService(
  root: string,
  directory: string,
  folder: string,
  shipped: ShippedService,
): Promise<string> {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, 'packages', shipped.service, shipped.entry)],
    outfile: path.join(directory, shipped.bundle),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: NODE_TARGET,
    mainFields: MAIN_FIELDS,
    external: OPTIONAL_REQUIRES,
    plugins: [FALLBACK_PLUGIN],
    metafile: true,
    sourcemap: true,
    logLevel: 'warning',
  });
  const inputs = Object.keys(result.metafile.inputs);
  const native = inputs.filter(
    input => input.endsWith('.node') || input.includes('node-gyp-build'),
  );
  if (native.length > 0) {
    throw new Error(
      `${folder}: ${shipped.bundle} would hold a native addon: ${native.join(', ')}`,
    );
  }
  writeFileSync(
    path.join(directory, shipped.notices),
    `${noticesOf(root, inputs)}\n`,
  );
  return `${folder}: ${shipped.bundle}, ${shipped.notices}`;
}

/** Where a package keeps the entry points of its programs, and where their bundles go. */
const PROGRAMS_PATH = 'src/programs';

const PROGRAM_BUNDLES_PATH = 'dist';

/** The program entry points of a package, sorted. */
function programEntries(directory: string): string[] {
  const folder = path.join(directory, PROGRAMS_PATH);
  return existsSync(folder)
    ? readdirSync(folder)
        .filter(name => name.endsWith('.ts'))
        .sort()
        .map(name => path.join(folder, name))
    : [];
}

/** The sha256 of `file`, in hexadecimal. */
function sha256Of(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * Writes the list of the sha256 of the shipped files, by their path under the target, and of the package's built files
 * that go with them, so that what is placed on a remote host can be checked against what the package shipped. A
 * missing built file fails, naming it.
 */
function writeHashes(
  directory: string,
  folder: string,
  shipped: CopiedFiles,
  hashes: NonNullable<CopiedFiles['hashes']>,
): void {
  const listed: Record<string, string> = {};
  for (const file of shipped.files) {
    listed[file] = sha256Of(path.join(directory, shipped.into, file));
  }
  for (const [name, built] of Object.entries(hashes.built)) {
    const from = path.join(directory, built);
    if (!existsSync(from)) {
      throw new Error(`${folder}: the built file ${built} is missing`);
    }
    listed[name] = sha256Of(from);
  }
  writeFileSync(
    path.join(directory, hashes.into),
    `${JSON.stringify(listed, null, 2)}\n`,
  );
}

/** Copies the files of a dependency into the package, byte for byte, and says so; a missing file fails, naming it. */
function copyShipped(
  directory: string,
  folder: string,
  shipped: CopiedFiles,
): string {
  const source = path.dirname(
    createRequire(path.join(directory, 'package.json')).resolve(
      `${shipped.from}/package.json`,
    ),
  );
  for (const file of shipped.files) {
    const from = path.join(source, file);
    if (!existsSync(from)) {
      throw new Error(`${folder}: ${shipped.from} has no file ${file}`);
    }
    const target = path.join(directory, shipped.into, file);
    mkdirSync(path.dirname(target), {recursive: true});
    copyFileSync(from, target);
  }
  if (shipped.hashes !== undefined) {
    writeHashes(directory, folder, shipped, shipped.hashes);
  }
  return `${folder}: ${shipped.into}`;
}

/**
 * Bundles the entry point of each named package folder under `<root>/packages`, or of every folder when `folders`
 * is empty, and returns one line per folder saying what happened. Throws for a folder that does not exist.
 */
export async function buildPackages(
  root: string,
  folders: string[],
  copied: Readonly<Record<string, CopiedFiles>> = COPIED_FILES,
  services: Readonly<Record<string, ShippedService>> = SHIPPED_SERVICES,
): Promise<string[]> {
  const selected = folders.length > 0 ? folders : packageFolders(root);
  const outcomes: string[] = [];
  const parsed: TranslatedFiles = new Map();
  for (const folder of selected) {
    const directory = path.join(root, 'packages', folder);
    if (!existsSync(directory)) {
      throw new Error(`no package folder packages/${folder}`);
    }
    const stringProblems = checkStringTables(root, folder, parsed);
    if (stringProblems.length > 0) {
      throw new Error(`${folder}: ${stringProblems.join('; ')}`);
    }
    const service = services[folder];
    if (service !== undefined) {
      outcomes.push(
        await buildShippedService(root, directory, folder, service),
      );
    }
    const entry = path.join(directory, ENTRY_PATH);
    if (!existsSync(entry)) {
      outcomes.push(`${folder}: no ${ENTRY_PATH}, skipped`);
      continue;
    }
    await build({
      entryPoints: [entry],
      outfile: path.join(directory, BUNDLE_PATH),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: NODE_TARGET,
      mainFields: MAIN_FIELDS,
      external: ['vscode'],
      sourcemap: true,
      logLevel: 'warning',
    });
    outcomes.push(`${folder}: ${BUNDLE_PATH}`);
    const webEntry = path.join(directory, WEB_ENTRY_PATH);
    if (existsSync(webEntry)) {
      await build({
        entryPoints: [webEntry],
        outfile: path.join(directory, WEB_BUNDLE_PATH),
        bundle: true,
        platform: 'browser',
        format: 'cjs',
        target: 'es2022',
        external: ['vscode'],
        sourcemap: true,
        logLevel: 'warning',
      });
      outcomes.push(`${folder}: ${WEB_BUNDLE_PATH}`);
    }
    const programs = programEntries(directory);
    if (programs.length > 0) {
      await build({
        entryPoints: programs,
        outdir: path.join(directory, PROGRAM_BUNDLES_PATH),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: NODE_TARGET,
        mainFields: MAIN_FIELDS,
        sourcemap: true,
        logLevel: 'warning',
      });
      outcomes.push(
        `${folder}: ${programs.map(entry => `${PROGRAM_BUNDLES_PATH}/${path.basename(entry, '.ts')}.js`).join(', ')}`,
      );
    }
    const shipped = copied[folder];
    if (shipped !== undefined) {
      outcomes.push(copyShipped(directory, folder, shipped));
    }
  }
  return outcomes;
}

if (isMainModule(import.meta.url)) {
  try {
    const outcomes = await buildPackages(
      REPOSITORY_ROOT,
      process.argv.slice(2),
    );
    for (const outcome of outcomes) {
      console.log(`build: ${outcome}`);
    }
  } catch (error) {
    console.error(`build: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
