/**
 * @fileoverview The Docker credentials of the host in the container (F-1005, cards #5922 to #5927): the launch
 * `containers-creds` and what its support module gives the rows.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile, execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  containerDockerFile,
  containerDockerFolder,
  HELPER_CREDENTIAL,
  HELPER_NOT_FOUND,
  HELPER_SERVER,
  HOST_HELPER,
  helpersOf,
  hostConfigBytes,
  prepareCredentialsLaunch,
  writeDockerConfigFolder,
  writeHostConfig,
} from '../windows/docker-credentials-support.ts';
import {folderOf, portsWindows} from '../windows/connected-windows.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  devContainersOf,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The setting that turns the Docker credentials step off. */
const SETTING = 'dev.containers.dockerCredentialHelper';

/** The file the container's `postStartCommand` writes: the step runs before the hooks, so it has run or been left out by then. */
const STARTED = '/tmp/c5712-started';

/** The registry the host configurations of the rows name. */
const REGISTRY = 'registry.invalid';

/** What the step writes as `credsStore`: `dev-containers-` and a version 4 UUID. */
const OWN_STORE =
  /^dev-containers-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** How an image the rows build has the `docker` program: a script that does nothing, a symlink to one, or none. */
type DockerKind = 'script' | 'symlink' | 'none';

/** The dockerfile line for each kind of image. */
const DOCKER_LINES: Record<DockerKind, string> = {
  script:
    "RUN printf '#!/bin/sh\\nexit 0\\n' > /usr/local/bin/docker && chmod 755 /usr/local/bin/docker",
  symlink: 'RUN ln -s /bin/true /usr/local/bin/docker',
  none: 'RUN true',
};

/** The tag of the run's dev container image with `kind` of `docker` and a user `dev`, built once per run. */
const built = new Map<DockerKind, Promise<string>>();
function imageWith(kind: DockerKind): Promise<string> {
  let image = built.get(kind);
  if (image === undefined) {
    const imageTag = `remote-oss-c5712-${kind}:${variable('HARNESS_RUN_ID')}`;
    const context = path.join(variable('HARNESS_RUN_FOLDER'), `c5712-${kind}`);
    mkdirSync(context, {recursive: true});
    writeFileSync(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN adduser -D dev && chmod g-s /home/dev\n${DOCKER_LINES[kind]}\n`,
    );
    image = execFileAsync('docker', [
      'build',
      '--tag',
      imageTag,
      ...runLabelArguments(),
      context,
    ]).then(() => imageTag);
    built.set(kind, image);
  }
  return image;
}

/** What the host configuration's write and read say on Windows. */
const WINDOWS_REFUSAL =
  "the host's Docker configuration on Windows is the account's profile (BR-17, #5758): no row writes it";

/** The message `action` throws; none when it does not. */
function throwsOf(action: () => unknown): string | undefined {
  try {
    action();
    return undefined;
  } catch (caught) {
    return (caught as Error).message;
  }
}

describe('the launch of the Docker credentials rows (card #5922)', function () {
  this.timeout(60_000);

  before(() => {
    prepareCredentialsLaunch();
  });

  afterEach(() => {
    writeHostConfig(undefined);
  });

  /** What the host helper does for `subcommand` with `input`, run as the product runs a helper: by name, from the PATH of the launch. */
  function helperOutcome(
    subcommand: string,
    input: string,
  ): {status: number; stdout: string; stderr: string} {
    try {
      return {
        status: 0,
        stdout: execFileSync(`docker-credential-${HOST_HELPER}`, [subcommand], {
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PATH: `${variable('HARNESS_PATH_EXTRA')}${path.delimiter}${process.env.PATH ?? ''}`,
          },
        }),
        stderr: '',
      };
    } catch (caught) {
      const failure = caught as {
        status: number;
        stdout: string;
        stderr: string;
      };
      return {
        status: failure.status,
        stdout: failure.stdout,
        stderr: failure.stderr,
      };
    }
  }

  it('tooling-5922 (c5922-launch): the editor’s home and Docker configuration folder are the run’s, the host configuration a row writes (not on Windows, where the product reads the account’s profile and the write is refused) reads back byte for byte and is removed again, and the host helper answers its one server and no other', () => {
    const home = variable('HOME');
    const dockerFolder = variable('DOCKER_CONFIG');
    writeDockerConfigFolder('{"credsStore": "none"}');
    let hostConfig: unknown;
    if (process.platform === 'win32') {
      hostConfig = {
        refused: throwsOf(() => {
          writeHostConfig('{}');
        }),
        readRefused: throwsOf(() => hostConfigBytes()),
      };
    } else {
      writeHostConfig('{"credsStore": "acc-creds"}');
      const written = hostConfigBytes()?.toString('utf8');
      writeHostConfig(undefined);
      hostConfig = {written, removed: hostConfigBytes()};
    }
    deepStrictEqual(
      {
        runsHome: home.startsWith(variable('HARNESS_RUN_FOLDER')),
        runsDockerFolder: dockerFolder.startsWith(
          variable('HARNESS_RUN_FOLDER'),
        ),
        hostConfig,
        known: helperOutcome('get', `${HELPER_SERVER}\n`),
        unknown: helperOutcome('get', 'other.invalid\n'),
      },
      {
        runsHome: true,
        runsDockerFolder: true,
        hostConfig:
          process.platform === 'win32'
            ? {
                refused: WINDOWS_REFUSAL,
                readRefused: WINDOWS_REFUSAL,
              }
            : {written: '{"credsStore": "acc-creds"}', removed: undefined},
        known: {
          status: 0,
          stdout: JSON.stringify(HELPER_CREDENTIAL),
          stderr: '',
        },
        unknown: {status: 1, stdout: '', stderr: `${HELPER_NOT_FOUND}\n`},
      },
    );
  });
});

describe('the write of the Docker credentials helper into the container (card #5922, F-1005 BR-1 to BR-5, BR-12, BR-17)', function () {
  this.timeout(900_000);
  const {connectedWith} = portsWindows();
  /** The host configurations the rows wrote, and what each held at the end of its row. */
  const hostConfigs: Array<{
    title: string;
    written: string | undefined;
    ended: string | undefined;
  }> = [];
  let current: {title: string; written: string | undefined} | undefined;

  before(() => {
    prepareCredentialsLaunch();
  });

  /** Writes the host's Docker configuration, which AC-10 reads again once the connection has ended. */
  function hostWrites(text: string | undefined, title: string): void {
    current = {title, written: text};
    writeHostConfig(text);
  }

  /** Records what the host's Docker configuration holds now against what the last `hostWrites` wrote: after every connection, before the next write. */
  function settled(): void {
    if (current !== undefined) {
      hostConfigs.push({
        ...current,
        ended: hostConfigBytes()?.toString('utf8'),
      });
      current = undefined;
    }
  }

  afterEach(async () => {
    settled();
    writeHostConfig(undefined);
    writeDockerConfigFolder(undefined);
    await setUserSetting(SETTING, undefined);
  });

  /** Connects the folder `name` in `kind` of image, as `user` (the image's own when none), and waits for the hooks to have run. */
  async function connected(
    name: string,
    kind: DockerKind,
    user?: string,
  ): Promise<string> {
    await connectedWith(name, {
      image: await imageWith(kind),
      ...(user === undefined ? {} : {remoteUser: user}),
      postStartCommand: `touch ${STARTED}`,
    });
    const [containerId = ''] = await devContainersOf(folderOf(name));
    await waitFor(
      'the container to have run its postStartCommand',
      () =>
        execFileAsync('docker', [
          'exec',
          containerId,
          'test',
          '-e',
          STARTED,
        ]).then(
          () => true,
          () => false,
        ),
      120_000,
    );
    settled();
    return containerId;
  }

  /** What the container holds of the write for the user whose home is `home`. */
  async function writtenIn(containerId: string, home: string) {
    const folder = await containerDockerFolder(containerId, home);
    const file = await containerDockerFile(containerId, home);
    const store =
      (JSON.parse(file?.text ?? '{}') as {credsStore?: string}).credsStore ??
      '';
    const helpers = await helpersOf(containerId);
    return {
      folder,
      file:
        file === undefined ? undefined : {mode: file.mode, owner: file.owner},
      store: {fresh: OWN_STORE.test(store), copied: store === HOST_HELPER},
      helpers: helpers.map(each => ({
        named: each.name === `docker-credential-${store}`,
        mode: each.mode,
        owner: each.owner,
      })),
    };
  }

  /** What `writtenIn` reads after the write of AC-1 for `owner` (`user:group`). */
  function wrote(owner: string): unknown {
    return {
      folder: {mode: '755', owner},
      file: {mode: '644', owner},
      store: {fresh: true, copied: false},
      helpers: [{named: true, mode: '755', owner: 'root:root'}],
    };
  }

  /** The `.docker` folders anywhere in the container's file system, but its `/proc`, `/sys` and `/dev`, and the helpers: what a connection that wrote nothing leaves. */
  async function leftBy(
    containerId: string,
  ): Promise<{folders: string; helpers: number}> {
    const {stdout} = await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      'find / \\( -path /proc -o -path /sys -o -path /dev \\) -prune -o -name .docker -type d -print 2>/dev/null; true',
    ]);
    return {
      folders: stdout.trim(),
      helpers: (await helpersOf(containerId)).length,
    };
  }

  /** What `leftBy` reads when nothing was written. */
  const NOTHING = {folders: '', helpers: 0};

  const CREDS_STORE = '{"credsStore": "acc-creds"}';

  it('F-1005 AC-1 (c5712-write): with the default setting, a docker on the user’s PATH and a host credsStore, the folder is 755 and the file 644, both the user’s, holding a fresh dev-containers-<uuid> credsStore not copied from the host, and the helper beside it is 755 root:root', async () => {
    hostWrites(CREDS_STORE, 'AC-1');
    const containerId = await connected('c5712-write', 'script', 'dev');
    deepStrictEqual(
      await writtenIn(containerId, '/home/dev'),
      wrote('dev:dev'),
    );
  });

  it('F-1005 AC-2 (c5712-setting-off): with the local setting false, nothing is made for any user', async () => {
    hostWrites(CREDS_STORE, 'AC-2');
    await setUserSetting(SETTING, false);
    const containerId = await connected('c5712-setting-off', 'script');
    deepStrictEqual(await leftBy(containerId), NOTHING);
  });

  it('F-1005 AC-3 (c5712-no-source): a host configuration with no usable credential source writes nothing to a new container, with or without a docker program', async () => {
    const results: unknown[] = [];
    for (const kind of ['script', 'none'] as const) {
      hostWrites('{"proxies": {}}', `AC-3 ${kind}`);
      results.push(
        await leftBy(await connected(`c5712-no-source-${kind}`, kind)),
      );
    }
    deepStrictEqual(results, [NOTHING, NOTHING]);
  });

  it('F-1005 AC-4 (c5712-no-docker): a host credsStore and no docker program on the user’s PATH writes nothing', async () => {
    hostWrites(CREDS_STORE, 'AC-4');
    const containerId = await connected('c5712-no-docker', 'none');
    const onPath = await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      'command -v docker',
    ]).then(
      () => true,
      () => false,
    );
    deepStrictEqual([onPath, await leftBy(containerId)], [false, NOTHING]);
  });

  it('F-1005 AC-5 (c5712-docker-symlink): a docker that is a symlink to a no-op program counts, and the write happens as in AC-1', async () => {
    hostWrites(CREDS_STORE, 'AC-5');
    const containerId = await connected(
      'c5712-docker-symlink',
      'symlink',
      'dev',
    );
    deepStrictEqual(
      await writtenIn(containerId, '/home/dev'),
      wrote('dev:dev'),
    );
  });

  it('F-1005 AC-12 (c5712-root): with remoteUser root the write targets /root/.docker, 755 and 644, root:root', async () => {
    hostWrites(CREDS_STORE, 'AC-12');
    const containerId = await connected('c5712-root', 'script', 'root');
    deepStrictEqual(await writtenIn(containerId, '/root'), wrote('root:root'));
  });

  it('F-1005 AC-26 (c5712-cred-helpers): a host configuration whose only source is a credHelpers entry gives the write of AC-1', async () => {
    hostWrites(`{"credHelpers": {"${REGISTRY}": "acc-creds"}}`, 'AC-26');
    const containerId = await connected('c5712-cred-helpers', 'script', 'dev');
    deepStrictEqual(
      await writtenIn(containerId, '/home/dev'),
      wrote('dev:dev'),
    );
  });

  it('F-1005 AC-27 (c5712-auths): a host configuration whose only source is an auths entry with a non-empty auth gives the write of AC-1', async () => {
    hostWrites(`{"auths": {"${REGISTRY}": {"auth": "dXNlcjpwYXNz"}}}`, 'AC-27');
    const containerId = await connected('c5712-auths', 'script', 'dev');
    deepStrictEqual(
      await writtenIn(containerId, '/home/dev'),
      wrote('dev:dev'),
    );
  });

  it('F-1005 AC-28 (c5712-unusable): none of the host configurations without a usable source gives a helper or a .docker folder: absent, {}, malformed, an empty credsStore, an empty credHelpers, an empty helper name, empty auths, an empty entry, an empty auth, only identitytoken, only username and password, and only unrelated keys', async () => {
    const shapes: Array<[string, string | undefined]> = [
      ['absent', undefined],
      ['empty-object', '{}'],
      ['malformed', '{"credsStore": '],
      ['empty-store', '{"credsStore": ""}'],
      ['empty-helpers', '{"credHelpers": {}}'],
      ['empty-helper-name', `{"credHelpers": {"${REGISTRY}": ""}}`],
      ['empty-auths', '{"auths": {}}'],
      ['empty-entry', `{"auths": {"${REGISTRY}": {}}}`],
      ['empty-auth', `{"auths": {"${REGISTRY}": {"auth": ""}}}`],
      [
        'identity-token',
        `{"auths": {"${REGISTRY}": {"identitytoken": "abc"}}}`,
      ],
      [
        'user-password',
        `{"auths": {"${REGISTRY}": {"username": "u", "password": "p"}}}`,
      ],
      ['unrelated', '{"detachKeys": "ctrl-e,e", "psFormat": "table"}'],
    ];
    const results: Array<[string, unknown]> = [];
    for (const [label, text] of shapes) {
      hostWrites(text, `AC-28 ${label}`);
      results.push([
        label,
        await leftBy(await connected(`c5712-unusable-${label}`, 'script')),
      ]);
    }
    deepStrictEqual(
      results,
      shapes.map(([label]) => [label, NOTHING]),
    );
  });

  it('F-1005 AC-21 (c5712-docker-config-env): on Linux the host source is the home’s .docker/config.json whatever DOCKER_CONFIG names: a home credsStore with an empty DOCKER_CONFIG file writes, and the reverse does not', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    hostWrites(CREDS_STORE, 'AC-21 home');
    writeDockerConfigFolder('{}');
    const homeOnly = await writtenIn(
      await connected('c5712-config-home', 'script', 'dev'),
      '/home/dev',
    );
    hostWrites('{}', 'AC-21 folder');
    writeDockerConfigFolder(CREDS_STORE);
    const folderOnly = await leftBy(
      await connected('c5712-config-folder', 'script'),
    );
    deepStrictEqual([homeOnly, folderOnly], [wrote('dev:dev'), NOTHING]);
  });

  it('F-1005 AC-10 (c5712-host-unchanged): the host’s Docker configuration was byte for byte what the row wrote when the row ended, in every row of this file', () => {
    deepStrictEqual(
      hostConfigs.filter(each => each.ended !== each.written),
      [],
    );
  });
});
