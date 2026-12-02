/**
 * @fileoverview The SSH host of the server acceptance tests: the harness's Alpine `sshd` container, started for one
 * test file with a key of its own, and a host channel over `ssh` and `scp` to it. Nothing here needs the editor.
 */

import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  nodeLocalFiles,
  nodeProcessSpawner,
  parseEffectiveOptions,
  type RunBase,
  SshHostChannel,
} from 'lib-ssh';
import {
  acceptanceRunId,
  connectRunNetwork,
  startHostContainer,
} from '../../../tools/acceptance-run.ts';
import {checked, runCommand} from '../../../tools/command-runner.ts';
import {harnessSshConfig} from '../../../tools/acceptance.ts';
import {downloadHostArguments} from '../../../tools/acceptance-downloads.ts';
import {makeRunKeys} from '../../../tools/acceptance-keys.ts';
import {hostBaseOf, shellVariantOf} from '../../../tools/host-variants.ts';

const REPOSITORY_ROOT = path.join(import.meta.dirname, '..', '..', '..');

/** How often and how long the fixture waits for the host to accept SSH. */
const READY_ATTEMPTS = 40;
const READY_INTERVAL_MILLISECONDS = 500;

/** A running host and what a test does with it. */
export interface RunningHost {
  /** The channel the library under test uses. */
  channel: SshHostChannel;
  /** What every `ssh` run to the host shares: the target, the settings and the options `ssh -G` computes. */
  base: RunBase;
  /** The same for another `Host` of the run's ssh_config, such as one added with `appendConfig`. */
  baseOf(alias: string): RunBase;
  /** The channel to another `Host` of the run's ssh_config, such as `readonly`. */
  channelOf(alias: string): SshHostChannel;
  /** Adds text to the run's ssh_config. */
  appendConfig(text: string): void;
  /** Makes an Ed25519 key pair at `keyFile`, its private key protected by `passphrase`. */
  generateKey(keyFile: string, passphrase: string): void;
  /** Lets the user `harness` log in with the public key in the local file. */
  authorize(publicKeyFile: string): void;
  /** The id of the host's container. */
  container: string;
  /** The port on this machine that reaches the host's `sshd`. */
  port: number;
  /** The host's address on the run network, which the `routed` alias names. */
  routedAddress: string;
  /** The run's folder: its keys and known hosts. */
  runFolder: string;
  /** How many logins the host's `sshd` has accepted since it started. */
  logins(): number;
  /** The output of a command run in the container as the user harness, outside SSH. */
  onHost(...command: string[]): string;
  /** The output of a command run in the container as root, to change the host before a test. */
  asRoot(...command: string[]): string;
  /** Starts a command in the container as root and leaves it running. */
  startDetached(...command: string[]): void;
  /** Copies a local file into the container, owned by the user harness. */
  copyIn(localFile: string, hostFile: string): void;
  /** Removes the container and the run's folder. */
  stop(): void;
}

async function waitForHost(configFile: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const result = runCommand('ssh', ['-F', configFile, 'harness', 'true']);
    if (result.status === 0) {
      return;
    }
    if (attempt === READY_ATTEMPTS) {
      throw new Error(`the host did not accept SSH: ${result.stderr.trim()}`);
    }
    await new Promise(resolve =>
      setTimeout(resolve, READY_INTERVAL_MILLISECONDS),
    );
  }
}

/** What every run to a `Host` of an ssh_config shares, with the options `ssh -G` computes for it. */
function baseFor(configFile: string, alias: string): RunBase {
  const parsed = parseEffectiveOptions(
    checked(runCommand, 'ssh', ['-F', configFile, '-G', alias]),
  );
  if ('parseError' in parsed) {
    throw new Error(`ssh -G ${alias}: ${parsed.parseError}`);
  }
  return {
    target: {host: alias},
    settings: {
      configFile,
      connectTimeout: 10,
      permitPtyAllocation: false,
      remoteCommandInEffect: false,
    },
    effective: parsed.options,
    programs: {sshProgram: 'ssh', scpProgram: 'scp'},
    homeFolder: tmpdir(),
    platform: process.platform === 'win32' ? 'windows' : 'linux',
  };
}

/** The channel to a host of the run's ssh_config over the `ssh` and `scp` clients. */
function channelTo(base: RunBase, alias = 'harness'): SshHostChannel {
  return new SshHostChannel({
    hostString: alias,
    platform: 'linux',
    base,
    spawner: nodeProcessSpawner,
    editorEnvironment: process.env,
    askpassEnvironment: {},
    files: nodeLocalFiles,
    scheduler: {
      setTimer: (milliseconds, callback) => {
        const timer = setTimeout(callback, milliseconds);
        return () => {
          clearTimeout(timer);
        };
      },
    },
    // deliberately below the product's 30-minute download bound (SERVER_BOUNDS.downloadSeconds): a CI row does not wait
    // that long on a stalled CDN; real-server.test.ts answers a timeout with one labelled infrastructure retry
    timeoutMilliseconds: 60000,
  });
}

/** The variant of the host a test asks for; what it leaves out is the default host. */
export interface HostVariant {
  /** The download tool the host keeps (`HOST_FETCH`). */
  fetch?: string;
  /**
   * The login shell of the user harness, a path the host image lists in `/etc/shells` (`HOST_SHELL`). When absent, the
   * shell the process was asked for with `HARNESS_HOST_SHELL`, else the image's `/bin/sh`.
   */
  shell?: string;
  /** Whether the host knows the download host's names (tooling-27), at Docker's bridge gateway. */
  downloads?: boolean;
}

/** Starts the host and waits until it accepts SSH; call `stop` when the tests are done, also after a failure. */
export async function startHost(
  variant: HostVariant = {},
): Promise<RunningHost> {
  const runFolder = mkdtempSync(path.join(tmpdir(), 'server-acceptance-'));
  const shell = variant.shell ?? shellVariantOf(process.env);
  let container = '';
  try {
    const runId = acceptanceRunId(process.env, process.pid);
    const hostBase = hostBaseOf(process.env);
    const host = startHostContainer(
      runCommand,
      REPOSITORY_ROOT,
      runId,
      runFolder,
      [
        ...(variant.fetch === undefined
          ? []
          : ['--env', `HOST_FETCH=${variant.fetch}`]),
        ...(shell === undefined ? [] : ['--env', `HOST_SHELL=${shell}`]),
        ...(variant.downloads === true ? downloadHostArguments() : []),
        ...makeRunKeys(runCommand, runFolder).hostArguments,
      ],
      hostBase,
    );
    container = host.container;
    for (const line of host.aptFetchLines) {
      console.log(`server acceptance: host ${hostBase}: ${line}`);
    }
    const port = host.port;
    const routedAddress = connectRunNetwork(runCommand, runId, container);
    const configFile = path.join(runFolder, 'ssh_config');
    // The server rows start no agent, and no row uses the alias that forwards one.
    writeFileSync(
      configFile,
      harnessSshConfig(
        port,
        runFolder,
        path.join(runFolder, 'agent.sock'),
        routedAddress,
      ),
    );
    await waitForHost(configFile);
    const base = baseFor(configFile, 'harness');
    const channel = channelTo(base);
    function stop(): void {
      runCommand('docker', ['rm', '--force', container]);
      rmSync(runFolder, {recursive: true, force: true});
    }
    return {
      channel,
      base,
      baseOf: alias => baseFor(configFile, alias),
      channelOf: alias => channelTo(baseFor(configFile, alias), alias),
      appendConfig: text => {
        appendFileSync(configFile, text);
      },
      container,
      port,
      routedAddress,
      runFolder,
      generateKey: (keyFile, passphrase) => {
        checked(runCommand, 'ssh-keygen', [
          '-q',
          '-t',
          'ed25519',
          '-N',
          passphrase,
          '-f',
          keyFile,
        ]);
      },
      authorize: publicKeyFile => {
        const publicKey = readFileSync(publicKeyFile, 'utf8').trim();
        checked(runCommand, 'docker', [
          'exec',
          '--user',
          'harness',
          container,
          'sh',
          '-c',
          `printf '%s\\n' '${publicKey}' >> /home/harness/.ssh/authorized_keys`,
        ]);
      },
      logins: () => {
        const output = runCommand('docker', ['logs', container]);
        return (
          `${output.stdout}${output.stderr}`.split('Accepted publickey')
            .length - 1
        );
      },
      onHost: (...command) =>
        checked(runCommand, 'docker', [
          'exec',
          '--user',
          'harness',
          container,
          ...command,
        ]),
      asRoot: (...command) =>
        checked(runCommand, 'docker', [
          'exec',
          '--user',
          'root',
          container,
          ...command,
        ]),
      startDetached: (...command) => {
        checked(runCommand, 'docker', [
          'exec',
          '--detach',
          '--user',
          'root',
          container,
          ...command,
        ]);
      },
      copyIn: (localFile, hostFile) => {
        checked(runCommand, 'docker', [
          'cp',
          localFile,
          `${container}:${hostFile}`,
        ]);
        checked(runCommand, 'docker', [
          'exec',
          '--user',
          'root',
          container,
          'chown',
          'harness:harness',
          hostFile,
        ]);
      },
      stop,
    };
  } catch (error) {
    if (container !== '') {
      runCommand('docker', ['rm', '--force', container]);
    }
    rmSync(runFolder, {recursive: true, force: true});
    throw error;
  }
}
