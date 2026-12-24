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
  closeWindow,
  connectedToContainer,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
  writeSetting,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  waitForDialog,
  statusBarItemIds,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {logMark, NO_NOTICES, noticesOf} from './dotfiles-support.ts';
import {
  docker,
  openedTerminal,
  terminalOutput,
} from '../windows/attach-support.ts';
import {folderOf, portsWindows} from '../windows/connected-windows.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  imageBuiltFrom,
  imageWithUser,
  VSCODE_METADATA_LINE,
  VSCODE_USER_LINE,
} from '../windows/user-image.ts';
import {
  containerDockerFile,
  containerDockerFolder,
  HELPER_CREDENTIAL,
  HELPER_NOT_FOUND,
  HELPER_SERVER,
  HOST_HELPER,
  helperRun,
  helperRunInWindow,
  helpersOf,
  hostConfigBytes,
  prepareCredentialsLaunch,
  writeDockerConfigFolder,
  writeHostConfig,
} from '../windows/docker-credentials-support.ts';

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

/** The socket of the Docker daemon the run's containers are on, which the CLI in a container reaches its daemon by. */
const DOCKER_SOCKET = '/var/run/docker.sock';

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

/** The status bar items in `own` that `without` does not show. */
function beyond(own: string[], without: string[]): string[] {
  return own.filter(item => !without.includes(item));
}

/** The text of the file `file` in container `containerId`; empty when it is no file or holds nothing. */
async function plainTextOf(containerId: string, file: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'sh',
    '-c',
    `test -f ${file} && cat ${file}; true`,
  ]);
  return stdout;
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

/** What the container holds of the write for the user whose home is `home`. */
async function writtenIn(containerId: string, home: string) {
  const folder = await containerDockerFolder(containerId, home);
  const file = await containerDockerFile(containerId, home);
  const store =
    (JSON.parse(file?.text ?? '{}') as {credsStore?: string}).credsStore ?? '';
  const helpers = await helpersOf(containerId);
  return {
    folder,
    file: file === undefined ? undefined : {mode: file.mode, owner: file.owner},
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

/** The remote user's home in the rows' containers. */
const CONTAINER_HOME = '/home/vscode';

/** The host configuration that meets the third condition: a `credsStore` the host's helper answers. */
const HOST_CONFIG = '{"credsStore": "acc-creds"}';

/** A value the product makes: `dev-containers-` and a version 4 UUID. */
const FRESH_VALUE =
  /^dev-containers-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The value of the first `"credsStore": "<value>"` pair, with or without spaces around the colon, of `text`; none when it has none. */
function credsStoreOf(text: string): string | undefined {
  return /"credsStore"\s*:\s*"([^"]*)"/u.exec(text)?.[1];
}

/** How a container holds the Docker configuration after a connect: its text exactly, and the helpers' names, oldest first. */
interface Held {
  text: string | undefined;
  helpers: string[];
}

describe('the shapes of the container’s Docker configuration (F-1005, card #5923)', function () {
  this.timeout(300_000);

  let userImage = '';
  const folders: string[] = [];

  before(async () => {
    prepareCredentialsLaunch();
    userImage = await imageWithUser('c5923-user');
  });

  beforeEach(() => {
    writeHostConfig(HOST_CONFIG);
  });

  afterEach(async () => {
    writeHostConfig(undefined);
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });

  /**
   * A folder whose image holds `startingText`, byte for byte, as the remote user's `.docker/config.json` (owned by
   * the user), and a `docker` on the PATH, which meets the second condition. The image is built before the connect, and
   * its file read back, so that the bytes a row compares with are the ones it holds.
   */
  async function folderHolding(
    label: string,
    startingText: string,
  ): Promise<{folder: string; start: string}> {
    const context = path.join(variable('HARNESS_RUN_FOLDER'), `${label}-image`);
    mkdirSync(context, {recursive: true});
    writeFileSync(path.join(context, 'start.json'), startingText);
    writeFileSync(
      path.join(context, 'Dockerfile'),
      [
        `FROM ${userImage}`,
        'RUN ln -s /bin/true /usr/local/bin/docker',
        `RUN mkdir -p ${CONTAINER_HOME}/.docker && chown vscode:vscode ${CONTAINER_HOME}/.docker`,
        `COPY --chown=vscode:vscode start.json ${CONTAINER_HOME}/.docker/config.json`,
        '',
      ].join('\n'),
    );
    const image = `${label}:${variable('HARNESS_RUN_ID')}`;
    await docker('build', '--tag', image, ...runLabelArguments(), context);
    const {stdout} = await execFileAsync('docker', [
      'run',
      '--rm',
      '--entrypoint',
      'cat',
      image,
      `${CONTAINER_HOME}/.docker/config.json`,
    ]);
    const folder = devContainerFolder(label, {image});
    folders.push(folder);
    return {folder, start: stdout};
  }

  /** Opens `folder` in its container, which is the same one when it exists, reads what it holds, and closes the window. */
  async function connected(
    folder: string,
  ): Promise<Held & {containerId: string}> {
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      const [containerId = ''] = await devContainersOf(folder);
      return {
        containerId,
        text: (await containerDockerFile(containerId, CONTAINER_HOME))?.text,
        helpers: (await helpersOf(containerId)).map(helper => helper.name),
      };
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  }

  /** The Docker configuration `text` as the product writes an object: tab-indented, with a line feed at its end. */
  function written(content: unknown): string {
    return `${JSON.stringify(content, null, '\t')}\n`;
  }

  it('F-1005 AC-6 (c5923-foreign): a foreign top-level credsStore leaves the file as it was and makes no helper', async () => {
    const {folder, start} = await folderHolding(
      'c5923-foreign',
      '{"credsStore": "existing-fake"}',
    );
    const held = await connected(folder);
    deepStrictEqual(
      {start, text: held.text, helpers: held.helpers},
      {
        start: '{"credsStore": "existing-fake"}',
        text: '{"credsStore": "existing-fake"}',
        helpers: [],
      },
    );
  });

  it('F-1005 AC-7 (c5923-no-credsstore): an object with other keys and no credsStore keeps them in order, adds credsStore after them, tab-indented, and ends with a line feed', async () => {
    const {folder} = await folderHolding(
      'c5923-no-credsstore',
      '{"auths": {"registry.invalid": {"auth": "eA=="}}, "other": 1}',
    );
    const held = await connected(folder);
    const value = credsStoreOf(held.text ?? '') ?? '';
    deepStrictEqual(
      {
        fresh: FRESH_VALUE.test(value),
        text: held.text,
        helpers: held.helpers,
      },
      {
        fresh: true,
        text: written({
          auths: {'registry.invalid': {auth: 'eA=='}},
          other: 1,
          credsStore: value,
        }),
        helpers: [`docker-credential-${value}`],
      },
    );
  });

  it('F-1005 AC-8 (c5923-reconnect): the same container reconnected gets a new credsStore value, and the earlier helper stays beside the new one', async () => {
    const {folder} = await folderHolding('c5923-reconnect', '{"auths": {}}');
    const first = await connected(folder);
    const second = await connected(folder);
    const earlier = credsStoreOf(first.text ?? '') ?? '';
    const later = credsStoreOf(second.text ?? '') ?? '';
    deepStrictEqual(
      {
        sameContainer: second.containerId === first.containerId,
        fresh: [FRESH_VALUE.test(earlier), FRESH_VALUE.test(later)],
        newValue: later !== earlier,
        helpers: second.helpers,
      },
      {
        sameContainer: true,
        fresh: [true, true],
        newValue: true,
        helpers: [`docker-credential-${earlier}`, `docker-credential-${later}`],
      },
    );
  });

  it('F-1005 AC-9 (c5923-compact): a single-line file with auths and a dev-containers- credsStore keeps auths, gets a new value and stays a single line, on connect and on reconnect', async () => {
    const {folder} = await folderHolding(
      'c5923-compact',
      '{"auths":{"registry.invalid":{}},"credsStore":"dev-containers-old"}',
    );
    const first = await connected(folder);
    const second = await connected(folder);
    const reads = [first, second].map(held => ({
      lines: (held.text ?? '').split('\n').filter(line => line !== '').length,
      keepsAuths: (held.text ?? '').includes('"auths":{"registry.invalid":{}}'),
      fresh: FRESH_VALUE.test(credsStoreOf(held.text ?? '') ?? ''),
    }));
    deepStrictEqual(
      {
        reads,
        newOnReconnect:
          credsStoreOf(second.text ?? '') !== credsStoreOf(first.text ?? ''),
      },
      {
        reads: [
          {lines: 1, keepsAuths: true, fresh: true},
          {lines: 1, keepsAuths: true, fresh: true},
        ],
        newOnReconnect: true,
      },
    );
  });

  it('F-1005 AC-16 (c5923-invalid-no-pair): a file that is not JSON and has no credsStore pair gets the pair on a line right after its first {, the rest unchanged, a line feed appended, and a helper', async () => {
    const original = '{ "auths": {}, not json';
    const {folder} = await folderHolding('c5923-invalid-no-pair', original);
    const held = await connected(folder);
    const text = held.text ?? '';
    const inserted = text.slice(1, text.length - (original.length - 1) - 1);
    const value = credsStoreOf(inserted) ?? '';
    deepStrictEqual(
      {
        startsWithBrace: text.startsWith('{'),
        endsWithRestAndLineFeed: text.endsWith(`${original.slice(1)}\n`),
        insertedLine: /^\n\t"credsStore": "[^"]*"$/u.test(inserted),
        fresh: FRESH_VALUE.test(value),
        helpers: held.helpers,
      },
      {
        startsWithBrace: true,
        endsWithRestAndLineFeed: true,
        insertedLine: true,
        fresh: true,
        helpers: [`docker-credential-${value}`],
      },
    );
  });

  it('F-1005 AC-17 (c5923-invalid-foreign): a file that is not JSON but has a credsStore pair with a foreign value stays as it was, with no helper', async () => {
    const original = '{ "credsStore": "existing-fake", not json';
    const {folder} = await folderHolding('c5923-invalid-foreign', original);
    const held = await connected(folder);
    deepStrictEqual(
      {text: held.text, helpers: held.helpers},
      {text: original, helpers: []},
    );
  });

  it('F-1005 AC-29 (c5923-values): an empty, dev-containers- or dev-containers-foo credsStore has only its value replaced and gets a helper, and my-dev-containers-x stays as it was', async () => {
    const cases = [
      '{"credsStore": ""}',
      '{"credsStore": "dev-containers-"}',
      '{"credsStore": "dev-containers-foo"}',
      '{"credsStore": "my-dev-containers-x"}',
    ];
    const observed: unknown[] = [];
    const expected: unknown[] = [];
    for (const [index, original] of cases.entries()) {
      const {folder} = await folderHolding(
        `c5923-values-${String(index)}`,
        original,
      );
      const held = await connected(folder);
      const value = credsStoreOf(held.text ?? '') ?? '';
      const foreign = original.includes('my-dev-containers-x');
      observed.push({
        text: held.text,
        fresh: FRESH_VALUE.test(value),
        helpers: held.helpers,
      });
      expected.push(
        foreign
          ? {text: original, fresh: false, helpers: []}
          : {
              // BR-4 (b): the value substituted, every other byte kept, and one line feed appended.
              text: `${original.replace(
                /("credsStore"\s*:\s*")[^"]*(")/u,
                `$1${value}$2`,
              )}\n`,
              fresh: true,
              helpers: [`docker-credential-${value}`],
            },
      );
    }
    deepStrictEqual(observed, expected);
  });

  it('F-1005 AC-30 (c5923-nested): a credsStore only inside auths or as a value leaves the content and adds a top-level one, tab-indented, with a helper', async () => {
    const shapes = [{auths: {credsStore: 'x'}}, {note: 'credsStore'}];
    const observed: unknown[] = [];
    const expected: unknown[] = [];
    for (const [index, shape] of shapes.entries()) {
      const {folder} = await folderHolding(
        `c5923-nested-${String(index)}`,
        JSON.stringify(shape),
      );
      const held = await connected(folder);
      const topValue =
        /^\t"credsStore": "([^"]*)"/mu.exec(held.text ?? '')?.[1] ?? '';
      observed.push({text: held.text, helpers: held.helpers});
      expected.push({
        text: written({...shape, credsStore: topValue}),
        helpers: [`docker-credential-${topValue}`],
      });
      observed.push(FRESH_VALUE.test(topValue));
      expected.push(true);
    }
    deepStrictEqual(observed, expected);
  });

  it('F-1005 AC-31 (c5923-empty): an empty or whitespace-only file becomes a tab-indented object with the single credsStore key, ends with } and a line feed, and gets a helper', async () => {
    const observed: unknown[] = [];
    const expected: unknown[] = [];
    for (const [index, original] of ['', ' \n\t \n'].entries()) {
      const {folder, start} = await folderHolding(
        `c5923-empty-${String(index)}`,
        original,
      );
      const held = await connected(folder);
      const value = credsStoreOf(held.text ?? '') ?? '';
      observed.push({start, text: held.text, helpers: held.helpers});
      expected.push({
        start: original,
        // BR-4 (a): a 0-byte file ends with one line feed, one holding only whitespace with two.
        text: `${written({credsStore: value})}${original === '' ? '' : '\n'}`,
        helpers: [`docker-credential-${value}`],
      });
      observed.push(FRESH_VALUE.test(value));
      expected.push(true);
    }
    deepStrictEqual(observed, expected);
  });

  it('F-1005 AC-32 (c5923-array-null): a file holding [] or null stays as it was, and a helper is made nevertheless', async () => {
    const observed: unknown[] = [];
    const expected: unknown[] = [];
    for (const [index, original] of ['[]', 'null'].entries()) {
      const {folder} = await folderHolding(
        `c5923-array-null-${String(index)}`,
        original,
      );
      const held = await connected(folder);
      observed.push({text: held.text, helpers: held.helpers.length});
      expected.push({text: original, helpers: 1});
    }
    deepStrictEqual(observed, expected);
  });

  it('F-1005 AC-33 (c5923-one-longer): a file the feature wrote is exactly one byte longer after the same container is reconnected, and only the value differs otherwise', async () => {
    const {folder} = await folderHolding('c5923-one-longer', '{"auths": {}}');
    const first = await connected(folder);
    const second = await connected(folder);
    const earlier = credsStoreOf(first.text ?? '') ?? '';
    const later = credsStoreOf(second.text ?? '') ?? '';
    deepStrictEqual(
      {
        sameContainer: second.containerId === first.containerId,
        longerBy:
          Buffer.byteLength(second.text ?? '') -
          Buffer.byteLength(first.text ?? ''),
        onlyTheValueDiffers:
          second.text === `${(first.text ?? '').replace(earlier, later)}\n`,
        newValue: later !== earlier,
      },
      {
        sameContainer: true,
        longerBy: 1,
        onlyTheValueDiffers: true,
        newValue: true,
      },
    );
  });
});

/** The remote user's home in the rows of card #5924. */
const DEV_HOME = '/home/dev';

/** The host helper's answer for the server it knows, as the terminal shows it, and the text it prints for any other. */
const KNOWN_ANSWER = JSON.stringify(HELPER_CREDENTIAL);

/** What a helper run came to, for a row to compare: the exit status and what it printed on either output. */
function shown(run: {exit: number; stdout: string; stderr: string}): {
  exit: number;
  printed: string;
} {
  return {exit: run.exit, printed: `${run.stdout}${run.stderr}`.trim()};
}

/**
 * What a run came to for a registry with no credential: the exit status and whether the not-found text was printed, since
 * the terminal's text of this run holds the printed line twice, once cut at the width of the terminal.
 */
function notFound(run: {exit: number; stdout: string; stderr: string}): {
  exit: number;
  saysNotFound: boolean;
} {
  return {
    exit: run.exit,
    saysNotFound: `${run.stdout}${run.stderr}`.includes(HELPER_NOT_FOUND),
  };
}

/** A host configuration `credsStore` naming the host's helper. */
const STORE_CONFIG = '{"credsStore": "acc-creds"}';

describe('the helper, the host counterpart and the setup failures of the Docker credentials (F-1005, card #5924)', function () {
  this.timeout(900_000);
  const {connectedWith, closeNow} = portsWindows();
  const failedFolders: string[] = [];
  const failedWindows: string[] = [];

  before(() => {
    prepareCredentialsLaunch();
  });

  afterEach(async () => {
    for (const window of failedWindows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    for (const folder of failedFolders.splice(0)) {
      await removeContainers(folder);
    }
    writeHostConfig(undefined);
    await setUserSetting(SETTING, undefined);
    await setUserSetting('dev.containers.logLevel', undefined);
  });

  /** The run's image of `base` with the lines of a Dockerfile after it, tagged by `name`. */
  async function imageAfter(
    name: string,
    base: DockerKind,
    lines: readonly string[],
  ): Promise<string> {
    const imageTag = `remote-oss-c5924-${name}:${variable('HARNESS_RUN_ID')}`;
    const context = path.join(variable('HARNESS_RUN_FOLDER'), `c5924-${name}`);
    mkdirSync(context, {recursive: true});
    writeFileSync(
      path.join(context, 'Dockerfile'),
      [`FROM ${await imageWith(base)}`, ...lines, ''].join('\n'),
    );
    await execFileAsync('docker', [
      'build',
      '--tag',
      imageTag,
      ...runLabelArguments(),
      context,
    ]);
    return imageTag;
  }

  /** Connects the folder `name` over `image` as the user `dev`, with the configuration `extra`: its window and container. */
  async function connect(
    name: string,
    image: string,
    extra: Readonly<Record<string, unknown>> = {},
  ): Promise<{window: string; containerId: string}> {
    const window = await connectedWith(name, {
      image,
      remoteUser: 'dev',
      ...extra,
    });
    const [containerId = ''] = await devContainersOf(folderOf(name));
    return {window, containerId};
  }

  /** Waits until the container holds `count` helpers, which the step makes before the hooks run. */
  async function helpersHeld(
    containerId: string,
    count: number,
  ): Promise<string[]> {
    await waitFor(
      `${String(count)} helper(s) in the container`,
      async () => (await helpersOf(containerId)).length >= count,
      120_000,
    ).catch(() => undefined);
    return (await helpersOf(containerId)).map(each => each.name);
  }

  it('F-1005 AC-15 (c5924-helper): a helper called with get from a bare docker exec exits 255 with nothing printed, from the window’s terminal it prints the host helper’s credential, an unknown registry gives the not-found text and exit 1, and no log line holds the credential or the request', async () => {
    writeHostConfig(STORE_CONFIG);
    const mark = logMark();
    const {window, containerId} = await connect(
      'c5924-helper',
      await imageWith('script'),
    );
    const [helper = ''] = await helpersHeld(containerId, 1);
    await openedTerminal(window);
    const known = `${HELPER_SERVER}\n`;
    const seen = {
      bare: await helperRun(containerId, helper, 'get', known),
      bareUnknown: await helperRun(
        containerId,
        helper,
        'get',
        'other.invalid\n',
      ),
      known: shown(await helperRunInWindow(window, helper, 'get', known)),
      unknown: notFound(
        await helperRunInWindow(window, helper, 'get', 'other.invalid\n'),
      ),
      logged: containersLogSince(mark).filter(
        line => line.includes('acc-secret') || line.includes(HELPER_SERVER),
      ),
    };
    deepStrictEqual(seen, {
      bare: {exit: 255, stdout: '', stderr: ''},
      bareUnknown: {exit: 255, stdout: '', stderr: ''},
      known: {exit: 0, printed: KNOWN_ANSWER},
      unknown: {exit: 1, saysNotFound: true},
      logged: [],
    });
  });

  it('F-1005 AC-18 (c5924-sources): the host end answers from a credHelpers entry before the credsStore, from the credsStore, and from an auths entry when there is neither, and a registry none of them knows gets the not-found text and exit 1', async () => {
    writeHostConfig(STORE_CONFIG);
    const {window, containerId} = await connect(
      'c5924-sources',
      await imageWith('script'),
    );
    const [helper = ''] = await helpersHeld(containerId, 1);
    await openedTerminal(window);
    function authFor(user: string, secret: string): string {
      return Buffer.from(`${user}:${secret}`).toString('base64');
    }
    const shapes: Array<[string, unknown]> = [
      [
        'credHelpers first',
        {
          credHelpers: {[HELPER_SERVER]: HOST_HELPER},
          credsStore: 'absent-store',
        },
      ],
      ['credsStore', {credsStore: HOST_HELPER}],
      [
        'auths',
        {auths: {[HELPER_SERVER]: {auth: authFor('acc-user', 'acc-secret')}}},
      ],
      [
        'auths of another registry',
        {auths: {'other.invalid': {auth: authFor('other', 'secret')}}},
      ],
    ];
    const answers: unknown[] = [];
    for (const [label, configuration] of shapes) {
      writeHostConfig(JSON.stringify(configuration));
      const run = await helperRunInWindow(
        window,
        helper,
        'get',
        `${HELPER_SERVER}\n`,
      );
      answers.push([label, shown(run)]);
    }
    const credential = {exit: 0, printed: KNOWN_ANSWER};
    deepStrictEqual(answers, [
      ['credHelpers first', credential],
      ['credsStore', credential],
      ['auths', credential],
      ['auths of another registry', {exit: 1, printed: HELPER_NOT_FOUND}],
    ]);
  });

  it('F-1005 AC-22 (c5924-log-levels): with dev.containers.logLevel at info and at trace the write of AC-1, the foreign credsStore of AC-6 and the setting off of AC-2 give the container of those criteria, and no dialog or notification of this feature shows', async () => {
    const foreign = await imageAfter('foreign', 'script', [
      `RUN mkdir -p ${DEV_HOME}/.docker && printf '{"credsStore": "foreign"}' > ${DEV_HOME}/.docker/config.json && chown -R dev:dev ${DEV_HOME}/.docker`,
    ]);
    const script = await imageWith('script');
    const outcomes: unknown[] = [];
    /** Connects the folder `name` over `image`, reads what `read` makes of its container, and closes the window. */
    async function observed<Value>(
      name: string,
      image: string,
      read: (containerId: string) => Promise<Value>,
      helpers = 0,
    ): Promise<[Value, unknown, string[]]> {
      const {window, containerId} = await connect(name, image);
      await helpersHeld(containerId, helpers);
      const seen = await read(containerId);
      const notices = await noticesOf(window);
      const items = await statusBarItemIds(window);
      await closeNow(window);
      return [seen, notices, items];
    }
    for (const level of ['info', 'trace']) {
      await setUserSetting('dev.containers.logLevel', level);
      writeHostConfig(STORE_CONFIG);
      const wrote = await observed(
        `c5924-log-${level}-write`,
        script,
        held => writtenIn(held, DEV_HOME),
        1,
      );
      const kept = await observed(
        `c5924-log-${level}-foreign`,
        foreign,
        async held => [
          (await containerDockerFile(held, DEV_HOME))?.text,
          (await helpersOf(held)).length,
        ],
      );
      await setUserSetting(SETTING, false);
      const disabled = await observed(`c5924-log-${level}-off`, script, leftBy);
      await setUserSetting(SETTING, undefined);
      // With the setting off the feature is absent, so the items another case shows beyond that window's are the feature's.
      outcomes.push([
        level,
        [wrote[0], wrote[1], beyond(wrote[2], disabled[2])],
        [kept[0], kept[1], beyond(kept[2], disabled[2])],
        [disabled[0], disabled[1], []],
      ]);
    }
    function levelOutcome(level: string): unknown {
      return [
        level,
        [wrote('dev:dev'), NO_NOTICES, []],
        [['{"credsStore": "foreign"}', 0], NO_NOTICES, []],
        [NOTHING, NO_NOTICES, []],
      ];
    }
    deepStrictEqual(outcomes, [levelOutcome('info'), levelOutcome('trace')]);
  });

  /** The buttons of the failure dialog of F-0410, in the editor's order. */
  const FAILURE_BUTTONS = [
    'Edit devcontainer.json Locally',
    'More Actions...',
    'Retry',
  ];

  /** Opens the folder `name` over `image` in the container as `user`, with the configuration `extra`, and gives the failure dialog it ends in. */
  async function failed(
    name: string,
    image: string,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<{window: string; folder: string; buttons: string[]}> {
    const folder = devContainerFolder(name, {
      name,
      image,
      remoteUser: 'dev',
      ...extra,
    });
    failedFolders.push(folder);
    const window = await openFolderWindow(folder);
    failedWindows.push(window);
    await reopenStarted(window);
    const dialog = await waitForDialog(window, 120_000).catch(() => undefined);
    return {window, folder, buttons: dialog?.buttons ?? []};
  }

  it('F-1005 AC-13 (c5924-on-create-fails): when onCreateCommand fails, the file and the helper already exist and stay unchanged while the setup-failure dialog shows, and after Retry the same container holds a new value and the earlier helper still', async () => {
    writeHostConfig(STORE_CONFIG);
    const shown = await failed('c5924-on-create', await imageWith('script'), {
      onCreateCommand: 'exit 1',
    });
    const [containerId = ''] = await devContainersOf(shown.folder);
    async function held(
      names: () => Promise<string[]>,
    ): Promise<{names: string[]; text: string | undefined}> {
      return {
        names: await names(),
        text: (await containerDockerFile(containerId, DEV_HOME))?.text,
      };
    }
    async function heldNow(): Promise<string[]> {
      return (await helpersOf(containerId)).map(each => each.name);
    }
    const first = await held(heldNow);
    await new Promise(resolve => setTimeout(resolve, 5000));
    const settled = await held(heldNow);
    await answerDialog(shown.window, 'Retry');
    const later = await held(() => helpersHeld(containerId, 2));
    function storeOf(text: string | undefined): string {
      return (
        (JSON.parse(text ?? '{}') as {credsStore?: string}).credsStore ?? ''
      );
    }
    deepStrictEqual(
      {
        buttons: shown.buttons,
        helpersAtDialog: first.names.length,
        unchangedWhileShown:
          settled.names.join() === first.names.join() &&
          settled.text === first.text,
        sameContainer:
          (await devContainersOf(shown.folder)).join() === containerId,
        helpersAfterRetry: later.names.length,
        earlierStays: first.names.every(name => later.names.includes(name)),
        valueIsNew: storeOf(later.text) !== storeOf(first.text),
        valuesAreOwn: [first.text, later.text].map(text =>
          OWN_STORE.test(storeOf(text)),
        ),
      },
      {
        buttons: FAILURE_BUTTONS,
        helpersAtDialog: 1,
        unchangedWhileShown: true,
        sameContainer: true,
        helpersAfterRetry: 2,
        earlierStays: true,
        valueIsNew: true,
        valuesAreOwn: [true, true],
      },
    );
  });

  it('F-1005 AC-14 (c5924-post-create-fails): when postCreateCommand fails on a configuration that meets the conditions, no error dialog appears, the window connects, and the write is the one of AC-1', async () => {
    writeHostConfig(STORE_CONFIG);
    const {window, containerId} = await connect(
      'c5924-post-create',
      await imageWith('script'),
      {postCreateCommand: 'exit 1'},
    );
    await helpersHeld(containerId, 1);
    await new Promise(resolve => setTimeout(resolve, 15_000));
    deepStrictEqual(
      {
        written: await writtenIn(containerId, DEV_HOME),
        dialog: await dialogOf(window),
        title: withoutAdministratorMark(await windowTitle(window)),
      },
      {
        written: wrote('dev:dev'),
        dialog: undefined,
        title: '[c5924-post-create [Dev Container: Forwards]]',
      },
    );
  });

  it('F-1005 AC-20 (c5924-docker-installed): with no docker in the image but an onCreateCommand that installs one, the first connect succeeds and writes nothing, and the same container reconnected gets the write of AC-1', async () => {
    writeHostConfig(STORE_CONFIG);
    const image = await imageAfter('open-bin', 'none', [
      'RUN chmod 777 /usr/local/bin',
    ]);
    const created = '/tmp/c5924-created';
    const {window, containerId} = await connect('c5924-docker-later', image, {
      onCreateCommand: `printf '#!/bin/sh\\nexit 0\\n' > /usr/local/bin/docker && chmod 755 /usr/local/bin/docker && touch ${created}`,
    });
    await waitFor(
      'the onCreateCommand to have installed docker',
      () =>
        execFileAsync('docker', [
          'exec',
          containerId,
          'test',
          '-e',
          created,
        ]).then(
          () => true,
          () => false,
        ),
      120_000,
    );
    await new Promise(resolve => setTimeout(resolve, 10_000));
    const first = {
      helpers: (await helpersOf(containerId)).length,
      folder: await containerDockerFolder(containerId, DEV_HOME),
    };
    await closeNow(window);
    const folder = folderOf('c5924-docker-later');
    const again = await openFolderWindow(folder);
    try {
      await reopenInContainer(again);
      await helpersHeld(containerId, 1);
      deepStrictEqual(
        {
          first,
          sameContainer: (await devContainersOf(folder)).join() === containerId,
          second: await writtenIn(containerId, DEV_HOME),
        },
        {
          first: {helpers: 0, folder: undefined},
          sameContainer: true,
          second: wrote('dev:dev'),
        },
      );
    } finally {
      await closeWindow(again).catch(() => undefined);
    }
  });

  it('F-1005 AC-34 (c5924-config-shapes): a .docker that is a plain file, and a config.json owned by root at mode 444, leave that file as it was, give a new helper, complete the connection and raise no notice', async () => {
    writeHostConfig(STORE_CONFIG);
    const plain = await imageAfter('plain-file', 'script', [
      `RUN printf plain > ${DEV_HOME}/.docker && chown dev:dev ${DEV_HOME}/.docker`,
    ]);
    const locked = await imageAfter('root-file', 'script', [
      `RUN mkdir -p ${DEV_HOME}/.docker && chown dev:dev ${DEV_HOME}/.docker && printf '{}' > ${DEV_HOME}/.docker/config.json && chmod 444 ${DEV_HOME}/.docker/config.json`,
    ]);
    const shapes: unknown[] = [];
    for (const [label, image] of [
      ['plain file', plain],
      ['root 444', locked],
    ] as const) {
      const {window, containerId} = await connect(
        `c5924-shape-${label.replace(' ', '-')}`,
        image,
      );
      await helpersHeld(containerId, 1);
      shapes.push([
        label,
        await containerDockerFolder(containerId, DEV_HOME),
        await containerDockerFile(containerId, DEV_HOME),
        await plainTextOf(containerId, `${DEV_HOME}/.docker`),
        (await helpersOf(containerId)).length,
        await noticesOf(window),
      ]);
      await closeNow(window);
    }
    deepStrictEqual(shapes, [
      [
        'plain file',
        {mode: '644', owner: 'dev:dev'},
        undefined,
        'plain',
        1,
        NO_NOTICES,
      ],
      [
        'root 444',
        {mode: '755', owner: 'dev:dev'},
        {mode: '444', owner: 'root:root', text: '{}'},
        '',
        1,
        NO_NOTICES,
      ],
    ]);
  });

  it('F-1005 AC-35 (c5924-read-only): with a /usr/local/bin that is not writable, the connection completes and the window retitles, no helper and no .docker exist, and no notice shows', async () => {
    writeHostConfig(STORE_CONFIG);
    const volume = `c5924-home-${variable('HARNESS_RUN_ID')}`;
    try {
      const {window, containerId} = await connect(
        'c5924-read-only',
        await imageWith('script'),
        {
          runArgs: [...runLabelArguments(), '--read-only', '--tmpfs', '/tmp'],
          mounts: [`source=${volume},target=${DEV_HOME},type=volume`],
        },
      );
      await new Promise(resolve => setTimeout(resolve, 15_000));
      deepStrictEqual(
        {
          title: withoutAdministratorMark(await windowTitle(window)),
          helpers: (await helpersOf(containerId)).length,
          folder: await containerDockerFolder(containerId, DEV_HOME),
          notices: await noticesOf(window),
        },
        {
          title: '[c5924-read-only [Dev Container: Forwards]]',
          helpers: 0,
          folder: undefined,
          notices: NO_NOTICES,
        },
      );
    } finally {
      await removeContainers(folderOf('c5924-read-only'));
      await execFileAsync('docker', ['volume', 'rm', '-f', volume]).catch(
        () => undefined,
      );
    }
  });

  it('F-1005 AC-36 (c5924-no-home): a remote user whose home does not exist and cannot be created gets the setup-failure dialog of F-0410 and no helper', async () => {
    writeHostConfig(STORE_CONFIG);
    const image = await imageAfter('no-home', 'script', [
      'RUN adduser -D -H -h /nonexistent nohome',
    ]);
    const shown = await failed('c5924-no-home', image, {remoteUser: 'nohome'});
    const [containerId = ''] = await devContainersOf(shown.folder);
    deepStrictEqual(
      {
        buttons: shown.buttons,
        helpers: (await helpersOf(containerId)).length,
      },
      {buttons: FAILURE_BUTTONS, helpers: 0},
    );
  });
});

/** `text` parsed as JSON; the text itself when it is not JSON, so a row compares it instead of throwing. */
function parsedOrText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The setting that turns the Docker credential helper of a connection off when it is `false`. */
const HELPER_SETTING = 'dev.containers.dockerCredentialHelper';

/**
 * Sets the helper setting for the connections to come, or removes it for `undefined`, and gives the editor a moment to
 * read its file. The setting is machine-scoped, so a window in a container never reads the local user's value, and the
 * wait of `setUserSetting` for every open window to read it would not end.
 */
async function setHelperSetting(value: boolean | undefined): Promise<void> {
  await writeSetting(HELPER_SETTING, value);
  await new Promise(resolve => setTimeout(resolve, 3_000));
}

/** The host's Docker configuration that names the host helper as its `credsStore`. */
const HOST_STORE = JSON.stringify({credsStore: HOST_HELPER});

/** The size and the modification time (seconds) of `file` in the container, none when it is not there. */
async function stampOf(
  containerId: string,
  file: string,
): Promise<string | undefined> {
  return docker('exec', containerId, 'stat', '-c', '%s %Y', file).then(
    stamp => stamp.trim(),
    () => undefined,
  );
}

/** What the credentials step left in the container: its helpers, and the remote user's configuration file with its stamp. */
async function leftIn(
  containerId: string,
  home: string,
): Promise<{
  helpers: Awaited<ReturnType<typeof helpersOf>>;
  file: Awaited<ReturnType<typeof containerDockerFile>>;
  stamp: string | undefined;
}> {
  return {
    helpers: await helpersOf(containerId),
    file: await containerDockerFile(containerId, home),
    stamp: await stampOf(containerId, `${home}/.docker/config.json`),
  };
}

describe('the Docker credentials of a connection: the setting, reconnects, a real Docker CLI and DOCKER_CONFIG (F-1005 part D, card #5925)', function () {
  this.timeout(900_000);
  const {connectedWith, closeNow} = portsWindows();
  const reopened: string[] = [];
  let withCli = '';

  before(async () => {
    prepareCredentialsLaunch();
    withCli = await imageBuiltFrom('c5925-cli', [
      'RUN apk add --no-cache docker-cli',
    ]);
  });

  afterEach(async () => {
    for (const window of reopened.splice(0)) {
      await closeWindow(window);
    }
    await setHelperSetting(undefined);
    writeHostConfig(undefined);
  });

  /**
   * Connects the folder `name` and waits up to 60 s for the connection to leave a helper, then up to 15 s for the
   * remote user's file in `home`: a connection that leaves either elsewhere or not at all then shows as a difference in
   * what a row reads, not as a timeout. Gives the window and the container.
   */
  async function connectedConfigured(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    home: string,
  ): Promise<{window: string; containerId: string}> {
    const window = await connectedWith(name, configuration);
    const containerId = await containerOf(name);
    await waitFor(
      `the helper of the connection in ${name}`,
      async () => (await helpersOf(containerId)).length > 0,
      60_000,
    ).catch(() => undefined);
    await waitFor(
      `the file of the connection in ${home} of ${name}`,
      async () => (await containerDockerFile(containerId, home)) !== undefined,
      15_000,
    ).catch(() => undefined);
    return {window, containerId};
  }

  /** The container of the folder `name`. */
  async function containerOf(name: string): Promise<string> {
    const [containerId = ''] = await devContainersOf(folderOf(name));
    return containerId;
  }

  /** Closes `window` and opens its folder again in a window that connects to the same container; gives the new window. */
  async function reconnected(window: string, name: string): Promise<string> {
    await closeNow(window);
    const later = await openFolderWindow(folderOf(name));
    reopened.push(later);
    await reopenStarted(later);
    await connectedToContainer(later);
    return later;
  }

  /** Whether the credential helper in `left` is the one the file in it names as its `credsStore`. */
  function fileNamesHelper(left: Awaited<ReturnType<typeof leftIn>>): boolean {
    const [helper] = left.helpers;
    const store = (JSON.parse(left.file?.text ?? '{}') as {credsStore?: string})
      .credsStore;
    return (
      helper !== undefined &&
      store !== undefined &&
      helper.name === `docker-credential-${store}`
    );
  }

  it('F-1005 AC-42 (c5925-setting-off): with the setting changed to false, nothing in the container changes, and a reconnect adds no helper and keeps the file and the helper', async () => {
    writeHostConfig(HOST_STORE);
    const {window, containerId} = await connectedConfigured(
      'c5925-setting-off',
      {image: withCli},
      '/root',
    );
    const before = await leftIn(containerId, '/root');
    await setHelperSetting(false);
    const afterChange = await leftIn(containerId, '/root');
    await reconnected(window, 'c5925-setting-off');
    const afterReconnect = await leftIn(containerId, '/root');
    deepStrictEqual(
      {
        configured: [before.helpers.length, fileNamesHelper(before)],
        afterChange,
        afterReconnect,
      },
      {
        configured: [1, true],
        afterChange: before,
        afterReconnect: before,
      },
    );
  });

  it('F-1005 AC-45 (c5925-earlier-helper): a later window that connects without writing still has the earlier helper answer get from its integrated terminal', async () => {
    writeHostConfig(HOST_STORE);
    const {window, containerId} = await connectedConfigured(
      'c5925-earlier-helper',
      {image: withCli},
      '/root',
    );
    const [earlier] = await helpersOf(containerId);
    await setHelperSetting(false);
    const later = await reconnected(window, 'c5925-earlier-helper');
    await openedTerminal(later);
    const answered = await helperRunInWindow(
      later,
      earlier?.name ?? '',
      'get',
      `${HELPER_SERVER}\n`,
    );
    deepStrictEqual(
      {
        helpers: (await helpersOf(containerId)).map(helper => helper.name),
        exit: answered.exit,
        answer: parsedOrText(answered.stdout),
      },
      {
        helpers: [earlier?.name],
        exit: 0,
        answer: HELPER_CREDENTIAL,
      },
    );
  });

  it('F-1005 AC-43 (c5925-terminal-pull): from an integrated terminal a docker pull passes the credential lookup as no credential and fails at the registry, with no lookup error', async () => {
    writeHostConfig(HOST_STORE);
    const {window, containerId} = await connectedConfigured(
      'c5925-terminal-pull',
      {
        image: withCli,
        mounts: [
          {
            type: 'bind',
            source: DOCKER_SOCKET,
            target: '/var/run/docker.sock',
          },
        ],
      },
      '/root',
    );
    const printed = await terminalOutput(
      window,
      containerId,
      'printed=$(docker pull other.invalid/none 2>&1; echo "exit:$?"); echo "$printed"',
    );
    const notFound = printed.indexOf(HELPER_NOT_FOUND);
    deepStrictEqual(
      {
        exit: Number(/exit:(\d+)\s*$/u.exec(printed)?.[1]),
        notFoundThenRegistry:
          notFound >= 0 && printed.indexOf('lookup other.invalid') > notFound,
        lookupError: printed.includes('error getting credentials'),
      },
      {exit: 1, notFoundThenRegistry: true, lookupError: false},
    );
  });

  it('F-1005 AC-46 (c5925-docker-config-env): a DOCKER_CONFIG of the container leaves the write in the remote user’s .docker, and an own file in that folder keeps its size and time', async () => {
    const dockerCli = 'RUN apk add --no-cache docker-cli';
    const fresh = await imageBuiltFrom('c5925-user', [
      VSCODE_USER_LINE,
      dockerCli,
      VSCODE_METADATA_LINE,
    ]);
    const own = await imageBuiltFrom('c5925-own', [
      VSCODE_USER_LINE,
      dockerCli,
      'RUN mkdir /home/vscode/.dcfg && printf \'{"credsStore":"r15-own"}\' > /home/vscode/.dcfg/config.json && chown -R vscode:vscode /home/vscode/.dcfg',
      VSCODE_METADATA_LINE,
    ]);
    const ownFolder = '/home/vscode/.dcfg';
    const ownFile = `${ownFolder}/config.json`;
    async function ownBefore(entry: string): Promise<string> {
      return (
        await docker('run', '--rm', own, 'stat', '-c', '%s %Y', entry)
      ).trim();
    }
    writeHostConfig(HOST_STORE);
    const environment = {DOCKER_CONFIG: '/home/vscode/.dcfg'};
    const read = [];
    for (const [name, image] of [
      ['c5925-env-fresh', fresh],
      ['c5925-env-own', own],
    ] as const) {
      const {containerId} = await connectedConfigured(
        name,
        {image, containerEnv: environment},
        '/home/vscode',
      );
      const left = await leftIn(containerId, '/home/vscode');
      read.push({
        file: {
          mode: left.file?.mode,
          owner: left.file?.owner,
          bytes: Number(left.stamp?.split(' ')[0]),
        },
        helperMatches: fileNamesHelper(left),
        helperOwner: left.helpers.map(helper => helper.owner),
        ownFolder: await stampOf(containerId, ownFolder),
        ownFile: await stampOf(containerId, ownFile),
      });
    }
    deepStrictEqual(read, [
      {
        file: {mode: '644', owner: 'vscode:vscode', bytes: 74},
        helperMatches: true,
        helperOwner: ['root:root'],
        ownFolder: undefined,
        ownFile: undefined,
      },
      {
        file: {mode: '644', owner: 'vscode:vscode', bytes: 74},
        helperMatches: true,
        helperOwner: ['root:root'],
        ownFolder: await ownBefore(ownFolder),
        ownFile: await ownBefore(ownFile),
      },
    ]);
  });
});
