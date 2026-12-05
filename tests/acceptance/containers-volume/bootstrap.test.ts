import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  openEmptyWindows,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {startClone} from './clone-start.ts';
import {clonedVolumes, dockerLines, removeClone} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The repository the rows clone: public, with a `.devcontainer/devcontainer.json`. */
const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';

/** The repository's own name: the folder under `/workspaces`, and the window's. */
const FOLDER = 'vscode-remote-try-node';

/** A glibc image with the Docker CLI and Git and no Node.js. */
const GLIBC_IMAGE = 'c0704-glibc';

/** A musl image with the Docker CLI and Git and no Node.js. */
const MUSL_IMAGE = 'c0704-musl-no-node';

/** The images' definitions; the Docker CLI's own image holds a static binary, which runs on either C library. */
const DOCKERFILES: ReadonlyArray<[string, string]> = [
  [
    GLIBC_IMAGE,
    [
      'FROM debian:bookworm-slim',
      'RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*',
      'COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker',
      '',
    ].join('\n'),
  ],
  [
    MUSL_IMAGE,
    [
      'FROM alpine:3.20',
      'RUN apk add --no-cache ca-certificates docker-cli git',
      '',
    ].join('\n'),
  ],
];

/** The step the log shows while the server's `node` is installed in the bootstrap container. */
const INSTALLING = 'Installing VS Code Server';

/** The detail of F-0410's generic dialog (S034). */
const SETUP_FAILED = 'An error occurred setting up the container.';

/** `docker build` of `dockerfile`, given on standard input, as `imageTag`. */
async function buildTag(imageTag: string, dockerfile: string): Promise<void> {
  const running = execFileAsync('docker', ['build', '-t', imageTag, '-']);
  running.child.stdin?.end(dockerfile);
  await running;
}

/** Whether `image` has a `node` on its `PATH`. */
async function nodeInImage(image: string): Promise<boolean> {
  try {
    await execFileAsync('docker', [
      'run',
      '--rm',
      '--entrypoint',
      '/bin/sh',
      image,
      '-c',
      'command -v node',
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The programs `docker top` lists for container `container`, by the base name of each process's first argument; none
 * once it is gone. `comm` would name the process's main thread, which Node.js names `MainThread`.
 */
async function processPrograms(container: string): Promise<string[]> {
  try {
    const {stdout} = await execFileAsync('docker', [
      'top',
      container,
      '-o',
      'pid,user,args',
    ]);
    return stdout
      .split('\n')
      .slice(1)
      .map(line => path.posix.basename(line.trim().split(/\s+/)[2] ?? ''))
      .filter(name => name !== '');
  } catch {
    return [];
  }
}

/**
 * Samples the processes of every running container of `image` until stopped: `stop` resolves to whether one of them
 * was a `node`.
 */
function nodeSampler(image: string): {stop(): Promise<boolean>} {
  const stopping = new AbortController();
  let seen = false;
  const sampled = (async () => {
    while (!stopping.signal.aborted && !seen) {
      for (const container of await dockerLines(
        'ps',
        '-q',
        '--filter',
        `ancestor=${image}`,
      )) {
        seen ||= (await processPrograms(container)).includes('node');
      }
      await delay(250);
    }
  })();
  return {
    stop: async () => {
      stopping.abort();
      await sampled;
      return seen;
    },
  };
}

/** A clone started with a bootstrap image: the log's length before it, its sampler, and the settings to restore. */
interface Started {
  mark: number;
  sampler: {stop(): Promise<boolean>};
  settingsBefore: string | undefined;
}

/** Starts a clone of the repository with `image` as the bootstrap image, sampling that image's containers. */
async function startWith(image: string): Promise<Started> {
  const settingsBefore = readUserSettings();
  await userSettings({'dev.containers.bootstrapImage': image});
  const started = {
    mark: containersLog().length,
    sampler: nodeSampler(image),
    settingsBefore,
  };
  await startClone(REPOSITORY);
  return started;
}

/** The entries at the root of volume `volume`, listed in a throwaway container. */
async function volumeEntries(volume: string): Promise<string[]> {
  return dockerLines(
    'run',
    '--rm',
    '--volume',
    `${volume}:/w`,
    'alpine:3.20',
    'ls',
    '-A',
    '/w',
  );
}

describe('The bootstrap container of a custom image (card #4183)', function () {
  this.timeout(1_200_000);
  before(async () => {
    await removeClone(REPOSITORY);
    for (const [imageTag, dockerfile] of DOCKERFILES) {
      await buildTag(imageTag, dockerfile);
    }
  });

  afterEach(async () => {
    await removeClone(REPOSITORY);
  });

  it('F-0704 AC-8 (c0704-glibc): a glibc image with the Docker CLI and Git but no Node.js runs node in the bootstrap container, installed with the server before the clone, and the window connects', async () => {
    const started = await startWith(GLIBC_IMAGE);
    await connectedToContainer(FOLDER, 900_000).finally(() => {
      restoreUserSettings(started.settingsBefore);
    });
    const shown = {
      nodeInImage: await nodeInImage(GLIBC_IMAGE),
      nodeInBootstrap: await started.sampler.stop(),
      installLogged: containersLogSince(started.mark).includes(INSTALLING),
      volumes: (await clonedVolumes(REPOSITORY)).length,
      remoteName: (await windowState(FOLDER)).remoteName,
    };
    await closeWindow(FOLDER);
    deepStrictEqual(shown, {
      nodeInImage: false,
      nodeInBootstrap: true,
      installLogged: true,
      volumes: 1,
      remoteName: 'dev-container',
    });
  });

  it('F-0704 AC-9 (c0704-musl-no-node): a musl image with the Docker CLI and Git but no Node.js does not hang: the installed node does not run there, and within 5 minutes S034 shows with the volume left behind, empty, and no bootstrap container', async () => {
    const known = openEmptyWindows();
    const started = await startWith(MUSL_IMAGE);
    const dialog = await waitForDialog(FOLDER, 300_000).finally(() => {
      restoreUserSettings(started.settingsBefore);
    });
    const volumes = await clonedVolumes(REPOSITORY);
    const shown = {
      detail: dialog.details,
      nodeInImage: await nodeInImage(MUSL_IMAGE),
      installLogged: containersLogSince(started.mark).includes(INSTALLING),
      volumes: volumes.length,
      entries: await volumeEntries(String(volumes[0]?.split(' ')[0])),
      bootstraps: await dockerLines(
        'ps',
        '-a',
        '-q',
        '--filter',
        `ancestor=${MUSL_IMAGE}`,
      ),
    };
    await started.sampler.stop();
    await answerDialog(FOLDER, 'Close Remote');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    await closeWindow(left);
    deepStrictEqual(shown, {
      detail: SETUP_FAILED,
      nodeInImage: false,
      installLogged: true,
      volumes: 1,
      entries: [],
      bootstraps: [],
    });
  });
});
