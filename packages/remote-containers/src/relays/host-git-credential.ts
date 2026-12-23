/**
 * @fileoverview The host's own `git credential` for the credential relay: run on this machine against its current Git
 * configuration, in the user's home folder, with terminal prompts off and no askpass program of the editor's in its
 * environment, so no box can show. Its standard output and error output come back whole, up to a cap.
 */

import {spawn} from 'node:child_process';
import {NODE_PROGRAM_LOOKUP, type ProgramLookup, programOnPath} from 'lib-host';
import type {CredentialOperation, CredentialRun} from './credential-relay.ts';

/** How long one request may take, in milliseconds: a helper that signs the user in through a browser can take long. */
const HOST_GIT_MILLISECONDS = 5 * 60_000;

/** The most of each stream that comes back, 256 KiB. */
const MAX_OUTPUT_BYTES = 256 * 1024;

/** The variables of the editor's own askpass programs, which a host request must not reach. */
const ASKPASS_VARIABLES = [
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'SSH_ASKPASS_REQUIRE',
  'VSCODE_GIT_ASKPASS_NODE',
  'VSCODE_GIT_ASKPASS_MAIN',
  'VSCODE_GIT_ASKPASS_EXTRA_ARGS',
  'VSCODE_GIT_IPC_HANDLE',
];

/** The environment of a host request: this process's, without the askpass variables, with prompts off. */
export function hostGitEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !ASKPASS_VARIABLES.includes(name)) {
      kept[name] = value;
    }
  }
  return {...kept, GIT_TERMINAL_PROMPT: '0'};
}

/** Appends `chunk` to `text`, keeping at most the cap. */
function capped(text: string, chunk: Buffer): string {
  return text.length >= MAX_OUTPUT_BYTES
    ? text
    : (text + chunk.toString('utf8')).slice(0, MAX_OUTPUT_BYTES);
}

/** Runs `git credential <operation>` with `input` on its standard input; it never rejects. */
export function runHostGitCredential(
  operation: CredentialOperation,
  input: string,
  cancellation: AbortSignal,
  host: HostGit,
): Promise<CredentialRun> {
  return runHostGit(['credential', operation], input, cancellation, {
    ...host,
    milliseconds: HOST_GIT_MILLISECONDS,
  });
}

/** Where and how a request to the host's Git runs. */
export interface HostGit {
  /** The user's home folder, where the request runs. */
  home: string;
  environment: Readonly<Record<string, string | undefined>>;
}

/**
 * Runs the host's `git`, which `lookup` finds on the `PATH` of the request, with `gitArguments` and `input`, bounded by
 * `milliseconds`; it never rejects, and a `git` that is not found is a failure that starts nothing.
 */
export function runHostGit(
  gitArguments: readonly string[],
  input: string,
  cancellation: AbortSignal,
  host: HostGit & {milliseconds: number},
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): Promise<CredentialRun> {
  return runHostProgram(
    'git',
    gitArguments,
    input,
    cancellation,
    {
      ...host,
      environment: hostGitEnvironment(host.environment),
    },
    lookup,
  );
}

/**
 * Runs the program `name`, which `lookup` finds on the `PATH` of `host.environment`, with `programArguments` and
 * `input` on its standard input, bounded by `host.milliseconds`; it never rejects, and a program that is not found is a
 * failure that starts nothing.
 */
export function runHostProgram(
  name: string,
  programArguments: readonly string[],
  input: string,
  cancellation: AbortSignal,
  host: HostGit & {milliseconds: number},
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): Promise<CredentialRun> {
  const program = programOnPath(name, host.environment, lookup);
  if (program === undefined) {
    return Promise.resolve({
      status: null,
      stdout: '',
      stderr: `${name} was not found on PATH`,
    });
  }
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    const child = spawn(program, programArguments, {
      cwd: host.home,
      env: host.environment,
      signal: AbortSignal.any([
        cancellation,
        AbortSignal.timeout(host.milliseconds),
      ]),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = capped(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = capped(stderr, chunk);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.once('error', error => {
      resolve({status: null, stdout, stderr: stderr || error.message});
    });
    child.once('close', status => {
      resolve({status, stdout, stderr});
    });
  });
}
