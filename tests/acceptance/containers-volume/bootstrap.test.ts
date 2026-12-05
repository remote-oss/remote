import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  windowState,
} from '../windows/harness.ts';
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

/** The command names `docker top` lists for container `container`; none once it is gone. */
async function processNames(container: string): Promise<string[]> {
  try {
    const {stdout} = await execFileAsync('docker', [
      'top',
      container,
      '-o',
      'pid,user,comm',
    ]);
    return stdout
      .split('\n')
      .slice(1)
      .map(line => line.trim().split(/\s+/).at(-1) ?? '')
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
        seen ||= (await processNames(container)).includes('node');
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

/** What a clone with `image` as the bootstrap image showed, once its window connected within `milliseconds`. */
async function cloneWith(
  image: string,
  milliseconds: number,
): Promise<{
  nodeInImage: boolean;
  nodeInBootstrap: boolean;
  installLogged: boolean;
  volumes: number;
  remoteName: string | null;
}> {
  const settingsBefore = readUserSettings();
  await userSettings({'dev.containers.bootstrapImage': image});
  const mark = containersLog().length;
  const sampler = nodeSampler(image);
  try {
    await startClone(REPOSITORY);
    await connectedToContainer(FOLDER, milliseconds);
  } finally {
    restoreUserSettings(settingsBefore);
  }
  const shown = {
    nodeInImage: await nodeInImage(image),
    nodeInBootstrap: await sampler.stop(),
    installLogged: containersLogSince(mark).includes(INSTALLING),
    volumes: (await clonedVolumes(REPOSITORY)).length,
    remoteName: (await windowState(FOLDER)).remoteName,
  };
  await closeWindow(FOLDER);
  return shown;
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
    deepStrictEqual(await cloneWith(GLIBC_IMAGE, 900_000), {
      nodeInImage: false,
      nodeInBootstrap: true,
      installLogged: true,
      volumes: 1,
      remoteName: 'dev-container',
    });
  });

  it('F-0704 AC-9 (c0704-musl-no-node): a musl image with the Docker CLI and Git but no Node.js does not hang: a node that runs there is installed, and the window connects within 5 minutes', async () => {
    deepStrictEqual(await cloneWith(MUSL_IMAGE, 300_000), {
      nodeInImage: false,
      nodeInBootstrap: true,
      installLogged: true,
      volumes: 1,
      remoteName: 'dev-container',
    });
  });
});
