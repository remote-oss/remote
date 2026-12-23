/**
 * @fileoverview The shutdown helper on the SSH host (cards #5665 and #5736, F-0417 AC-29, AC-31, AC-32): a window whose
 * container runs on the engine of an SSH host stops that container, on that host, once the window closes, and leaves it
 * running when the configuration says shutdownAction none. The host is a container that runs sshd and its own Docker
 * (AC-31, AC-32), and the machine of the run itself, reached through the pinned sshd the harness starts as the run's
 * user (AC-29).
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {promisify} from 'node:util';
import {
  putRunEnvironmentBack,
  type RunnerSshHost,
  runnerSshHost,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  inWindow,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hostLines} from './host-clone.ts';

const execFileAsync = promisify(execFile);

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const STOPPED_MILLISECONDS = 30_000;
const STILL_UP_MILLISECONDS = 40_000;

/** What a row needs of its SSH host: its folder for a window, the window's opening, and a command run on it. */
interface Target {
  folderOf(name: string): string;
  open(name: string): Promise<void>;
  inHost(...command: string[]): Promise<string>;
}

/** The target of a host that is a container, whose folders are under the `engine` account's home. */
function engineTarget(host: SshEngineHost): Target {
  return {
    folderOf: name => `/home/engine/${name}`,
    open: name => host.open(name),
    inHost: (...command) => host.inHost(...command),
  };
}

/** Opens window `name` on a folder of `target` whose configuration has `extra`, reopens it in the container and waits for it. */
async function containerWindow(
  target: Target,
  name: string,
  extra: Record<string, unknown>,
): Promise<void> {
  const folder = target.folderOf(name);
  await target.inHost('rm', '-rf', folder);
  await target.inHost('mkdir', '-p', `${folder}/.devcontainer`);
  const text = JSON.stringify({
    name,
    image: variable('HARNESS_DEVCONTAINER_IMAGE'),
    runArgs: runLabelArguments(),
    ...extra,
  });
  await target.inHost(
    'sh',
    '-c',
    `printf '%s' '${text}' > ${folder}/.devcontainer/devcontainer.json`,
  );
  await target.open(name);
  await waitFor(
    'the window to read its folder',
    () =>
      inWindow(name, 'acceptance.agent.statFolder').then(
        () => true,
        () => false,
      ),
    240_000,
  );
  await startInWindow(name, 'remote-containers.reopenInContainer');
  await connectedToContainer(name, 900_000);
}

/** The states `target`'s engine gives the containers of window `name`'s folder. */
function statesOf(target: Target, name: string): Promise<string[]> {
  return hostLines(
    target,
    'ps',
    '-a',
    '--filter',
    `label=devcontainer.local_folder=${target.folderOf(name)}`,
    '--format',
    '{{.State}}',
  );
}

/** What a request for `url` answers, or why it did not: any answer shows that something listens there. */
async function answerOf(url: string): Promise<string> {
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(5000)});
    return `answered ${String(response.status)}`;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    return `no answer: ${String(error)}${cause === undefined ? '' : ` (${JSON.stringify(cause)})`}`;
  }
}

/**
 * The base of the download host that the runner's own sshd session reaches: the loopback address the harness gives, or
 * the Docker gateway at its port. When neither answers, the error names what each one said and what listens on the
 * machine, which is what the card needs to say why.
 */
async function reachableDownloadBase(): Promise<string> {
  const local = variable('HARNESS_DOWNLOADS_LOCAL');
  const port = new URL(local).port;
  const gateway = (
    await execFileAsync('docker', [
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{(index .IPAM.Config 0).Gateway}}',
    ]).catch(() => ({stdout: ''}))
  ).stdout.trim();
  const candidates = [
    local,
    ...(gateway === '' ? [] : [`http://${gateway}:${port}`]),
  ];
  const answers: string[] = [];
  for (const candidate of candidates) {
    const answer = await answerOf(`${candidate}/ok/linux-x64/probe`);
    if (answer.startsWith('answered')) {
      return candidate;
    }
    answers.push(`${candidate}: ${answer}`);
  }
  const listening = await execFileAsync('ss', ['-ltn']).then(
    result => result.stdout,
    () => 'ss is not available',
  );
  throw new Error(
    `the runner reaches no download host: ${answers.join('; ')}; listening:\n${listening}`,
  );
}

/** The two halves of the rows on `target`: closing stops the container, and shutdownAction none leaves it running. */
function stopsAndKeeps(
  target: () => Target,
  names: {stop: string; none: string},
): {stop: () => Promise<void>; none: () => Promise<void>} {
  return {
    stop: async () => {
      await containerWindow(target(), names.stop, {});
      const before = await statesOf(target(), names.stop);
      await closeWindow(names.stop);
      await waitFor(
        'the host’s container to be Exited',
        async () =>
          (await statesOf(target(), names.stop)).every(
            state => state === 'exited',
          ),
        STOPPED_MILLISECONDS,
      );
      deepStrictEqual(
        [before, await statesOf(target(), names.stop)],
        [['running'], ['exited']],
      );
    },
    none: async () => {
      await containerWindow(target(), names.none, {shutdownAction: 'none'});
      await closeWindow(names.none);
      await new Promise(resolve => setTimeout(resolve, STILL_UP_MILLISECONDS));
      deepStrictEqual(await statesOf(target(), names.none), ['running']);
    },
  };
}

describe('The shutdown helper on the SSH host stops the host’s container when the window closes (card #5665)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function target(): Target {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return engineTarget(host);
  }

  const rows = stopsAndKeeps(target, {
    stop: 'c5665-host-stop',
    none: 'c5665-host-none',
  });

  it(
    'F-0417 AC-31 (c5665-host-stop): closing the window stops the container on the SSH host within thirty seconds',
    rows.stop,
  );

  it(
    'F-0417 AC-32 (c5665-host-none): with shutdownAction none the container is still Up forty seconds after the window closed',
    rows.none,
  );
});

describe('The shutdown helper on an SSH host that is the machine of the run (card #5736)', function () {
  this.timeout(1_800_000);
  let host: RunnerSshHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await runnerSshHost();
    // The runner reaches the download host by an address, where the container hosts use its name.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${await reachableDownloadBase()}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function target(): Target {
    if (host === undefined) {
      throw new Error('the runner’s sshd did not start');
    }
    return host;
  }

  // What the CLI download of a failed row asked for and what the runner's sshd logged, in the job log.
  afterEach(function () {
    if (this.currentTest?.state === 'failed') {
      const requests = readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
        .split('\n')
        .slice(-40);
      console.log(
        `the download host's last requests:\n${requests.join('\n')}\nthe runner's sshd log:\n${host?.sshdLog().join('\n') ?? ''}`,
      );
    }
  });

  const rows = stopsAndKeeps(target, {
    stop: 'c5736-runner-stop',
    none: 'c5736-runner-none',
  });

  it(
    'F-0417 AC-29 (c5736-runner-stop): with the runner as the SSH host, closing the window stops the container on the runner within thirty seconds',
    rows.stop,
  );

  it(
    'F-0417 AC-29 (c5736-runner-none): with the runner as the SSH host and shutdownAction none the container is still Up forty seconds after the window closed',
    rows.none,
  );
});
