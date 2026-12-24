/**
 * @fileoverview What the rows of F-1005 (Docker credentials in the container) share: the launch `containers-creds`, whose
 * editor has a home of the run's and a Docker configuration folder of the run's, the host's credential helper
 * `docker-credential-acc-creds` that the launch's PATH reaches, the host's Docker configuration a row writes, and what a
 * container holds of the write.
 */

import {execFile, spawn} from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {docker, printedInTerminal, terminalOutput} from './attach-support.ts';
import {variable} from './harness.ts';
import {
  compileWindowsProgram,
  windowsRelaySource,
} from './windows-stand-ins.ts';

const execFileAsync = promisify(execFile);

/** The label of the launch whose editor has the run's own home and Docker configuration folder. */
export const credentialsLaunch = 'containers-creds';

/** The name of the host's credential helper, `docker-credential-acc-creds` on the launch's PATH. */
export const HOST_HELPER = 'acc-creds';

/** The server the host helper has a credential for. */
export const HELPER_SERVER = 'acc.invalid';

/** What the host helper prints for `get` of `HELPER_SERVER`. */
export const HELPER_CREDENTIAL = {
  ServerURL: HELPER_SERVER,
  Username: 'acc-user',
  Secret: 'acc-secret',
} as const;

/** What the host helper prints, on its error output, for any other server. */
export const HELPER_NOT_FOUND = 'credentials not found in native keychain';

/** The source of the host helper, which Docker's credential helper protocol runs with a subcommand and the request on its standard input. */
const HELPER_SOURCE = `const chunks = [];
process.stdin.on('data', chunk => chunks.push(chunk));
process.stdin.on('end', () => {
  const server = Buffer.concat(chunks).toString('utf8').trim();
  const [subcommand] = process.argv.slice(2);
  if (subcommand === 'get') {
    if (server === ${JSON.stringify(HELPER_SERVER)}) {
      process.stdout.write(${JSON.stringify(JSON.stringify(HELPER_CREDENTIAL))});
      return;
    }
    process.stderr.write(${JSON.stringify(HELPER_NOT_FOUND)} + '\\n');
    process.exit(1);
  }
  if (subcommand === 'list') {
    process.stdout.write('{}');
  }
});
`;

/** The home folder of the launch's editor: a folder of the run's, so that no row touches the account's. */
function launchHome(): string {
  return variable('HOME');
}

/** The Docker configuration folder of the launch's editor: a folder of the run's. */
function launchDockerFolder(): string {
  return variable('DOCKER_CONFIG');
}

/** The file of the host's Docker configuration that the product reads: `.docker/config.json` in the launch's home. */
function hostConfigFile(): string {
  return path.join(launchHome(), '.docker', 'config.json');
}

/** The file `config.json` of the launch's Docker configuration folder. */
function dockerFolderFile(): string {
  return path.join(launchDockerFolder(), 'config.json');
}

/** The `currentContext` of the account's own Docker configuration, which the engine may be reached through; none when it sets none. */
function accountContext(): string | undefined {
  const file = path.join(variable('HARNESS_HOST_DOCKER_CONFIG'), 'config.json');
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      currentContext?: unknown;
    };
    return typeof parsed.currentContext === 'string'
      ? parsed.currentContext
      : undefined;
  } catch {
    return undefined;
  }
}

/** Writes the Docker configuration folder's `config.json` with `text`'s keys and the account's `currentContext`. */
function writeFolderFile(text: string | undefined): void {
  const context = accountContext();
  const keys = text === undefined ? {} : (JSON.parse(text) as object);
  mkdirSync(launchDockerFolder(), {recursive: true});
  writeFileSync(
    dockerFolderFile(),
    JSON.stringify({
      ...keys,
      ...(context === undefined ? {} : {currentContext: context}),
    }),
  );
}

/**
 * Makes the launch ready for a row: the home's `.docker` folder, the Docker configuration folder holding the account's
 * contexts (the engine may be reached through one) and its `currentContext` only, and the host helper in the folder of
 * the run's stand-in programs. A row calls it in `before`.
 */
export function prepareCredentialsLaunch(): void {
  mkdirSync(path.dirname(hostConfigFile()), {recursive: true});
  const contexts = path.join(
    variable('HARNESS_HOST_DOCKER_CONFIG'),
    'contexts',
  );
  if (existsSync(contexts)) {
    cpSync(contexts, path.join(launchDockerFolder(), 'contexts'), {
      recursive: true,
    });
  }
  writeFolderFile(undefined);
  const folder = variable('HARNESS_PATH_EXTRA');
  mkdirSync(folder, {recursive: true});
  const script = path.join(folder, `docker-credential-${HOST_HELPER}.cjs`);
  writeFileSync(script, HELPER_SOURCE);
  if (process.platform === 'win32') {
    compileWindowsProgram(
      windowsRelaySource(process.execPath, script),
      path.join(folder, `docker-credential-${HOST_HELPER}.exe`),
    );
  } else {
    const wrapper = path.join(folder, `docker-credential-${HOST_HELPER}`);
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
    );
    chmodSync(wrapper, 0o755);
  }
}

/** Throws on Windows: the product reads the account's own profile there, not the launch's home (F-1005 BR-17, #5758), so no row writes the host's configuration. */
function refuseOnWindows(): void {
  if (process.platform === 'win32') {
    throw new Error(
      "the host's Docker configuration on Windows is the account's profile (BR-17, #5758): no row writes it",
    );
  }
}

/** Writes the host's Docker configuration, `.docker/config.json` of the launch's home, with `text`; removes it when `text` is `undefined`. */
export function writeHostConfig(text: string | undefined): void {
  refuseOnWindows();
  if (text === undefined) {
    rmSync(hostConfigFile(), {force: true});
    return;
  }
  mkdirSync(path.dirname(hostConfigFile()), {recursive: true});
  writeFileSync(hostConfigFile(), text);
}

/** Writes the `config.json` of the launch's Docker configuration folder with `text`'s keys, keeping the account's `currentContext`; with `undefined` it holds that alone. */
export function writeDockerConfigFolder(text: string | undefined): void {
  writeFolderFile(text);
}

/** The bytes of the host's Docker configuration; none when there is no file. */
export function hostConfigBytes(): Buffer | undefined {
  refuseOnWindows();
  return existsSync(hostConfigFile())
    ? readFileSync(hostConfigFile())
    : undefined;
}

/** The mode (octal digits) and owner (`user:group`) of a file or folder of a container, and the text of a file. */
interface ContainerEntry {
  mode: string;
  owner: string;
}

/** What `path` is in the container: its mode and owner, or none when it is not there. */
async function containerEntry(
  containerId: string,
  entry: string,
): Promise<ContainerEntry | undefined> {
  const stat = await docker(
    'exec',
    containerId,
    'stat',
    '-c',
    '%a %U:%G',
    entry,
  ).catch(() => undefined);
  if (stat === undefined) {
    return undefined;
  }
  const [mode = '', owner = ''] = stat.split(' ');
  return {mode, owner};
}

/** The `.docker/config.json` in `home` of the container: its mode, owner and text, exactly as it is, with every line feed; none when it is not there. */
export async function containerDockerFile(
  containerId: string,
  home: string,
): Promise<(ContainerEntry & {text: string}) | undefined> {
  const file = `${home}/.docker/config.json`;
  const entry = await containerEntry(containerId, file);
  return entry === undefined
    ? undefined
    : {
        ...entry,
        text: (
          await execFileAsync('docker', ['exec', containerId, 'cat', file])
        ).stdout,
      };
}

/** The `.docker` folder in `home` of the container: its mode and owner; none when it is not there. */
export function containerDockerFolder(
  containerId: string,
  home: string,
): Promise<ContainerEntry | undefined> {
  return containerEntry(containerId, `${home}/.docker`);
}

/** The credential helpers of the product in the container, `/usr/local/bin/docker-credential-dev-containers-*`, oldest first by modification time. */
export async function helpersOf(
  containerId: string,
): Promise<Array<{name: string; mode: string; owner: string}>> {
  const listed = await docker(
    'exec',
    containerId,
    'sh',
    '-c',
    'ls -tr /usr/local/bin/docker-credential-dev-containers-* 2>/dev/null; true',
  );
  const found: Array<{name: string; mode: string; owner: string}> = [];
  for (const file of listed.split('\n').filter(line => line !== '')) {
    const entry = await containerEntry(containerId, file);
    if (entry !== undefined) {
      found.push({name: path.posix.basename(file), ...entry});
    }
  }
  return found;
}

/** What a helper run came to: its exit status and what it printed. */
interface HelperRun {
  exit: number;
  stdout: string;
  stderr: string;
}

/** Runs `helper` (a file name in `/usr/local/bin`) with `subcommand` and `input` on its standard input, through a bare `docker exec -i`. */
export async function helperRun(
  containerId: string,
  helper: string,
  subcommand: string,
  input: string,
): Promise<HelperRun> {
  return new Promise(resolve => {
    const child = spawn('docker', [
      'exec',
      '-i',
      containerId,
      `/usr/local/bin/${helper}`,
      subcommand,
    ]);
    const printed: Buffer[] = [];
    const failed: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => printed.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => failed.push(chunk));
    child.on('close', code => {
      resolve({
        exit: code ?? -1,
        stdout: Buffer.concat(printed).toString('utf8'),
        stderr: Buffer.concat(failed).toString('utf8'),
      });
    });
    child.stdin.end(input);
  });
}

/** The marker between a helper's output and its error output in what a terminal run writes. */
const EXIT_MARKER = '--exit:';

/**
 * Runs `helper` with `subcommand` and `input` in the integrated terminal of window `window`, which is in a container,
 * and reads the exit status and the two outputs from what the terminal wrote there. The container is the one whose
 * hostname the terminal prints. The shell writes the whole text at once, after the helper has ended, so a read of the
 * file never holds a part of it.
 */
export async function helperRunInWindow(
  window: string,
  helper: string,
  subcommand: string,
  input: string,
): Promise<HelperRun> {
  const containerId = await printedInTerminal(
    window,
    'creds-host',
    '$(hostname)',
  );
  const quoted = input.split("'").join("'\\''");
  const written = await terminalOutput(
    window,
    containerId,
    `printf '%s\\n' "$({ printf '%s' '${quoted}' | /usr/local/bin/${helper} ${subcommand} 2>/tmp/helper-err; printf '\\n${EXIT_MARKER}%s\\n' $?; cat /tmp/helper-err; })"`,
  );
  const markerAt = written.lastIndexOf(`\n${EXIT_MARKER}`);
  const rest = written.slice(markerAt + 1 + EXIT_MARKER.length);
  const [status = '-1', ...errorLines] = rest.split('\n');
  return {
    exit: Number(status),
    stdout: written.slice(0, markerAt),
    stderr: errorLines.join('\n').trim(),
  };
}
