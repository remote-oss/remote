/**
 * @fileoverview The Docker credentials of the host in the container (F-1005, cards #5922 to #5927): the launch
 * `containers-creds` and what its support module gives the rows.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {docker, openedTerminal} from '../windows/attach-support.ts';
import {folderOf, portsWindows} from '../windows/connected-windows.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainersOf,
  reopenStarted,
  variable,
  waitFor,
  writeSetting,
} from '../windows/harness.ts';
import {
  imageBuiltFrom,
  VSCODE_METADATA_LINE,
  VSCODE_USER_LINE,
} from '../windows/user-image.ts';
import {
  containerDockerFile,
  helperRunInWindow,
  helpersOf,
  HELPER_CREDENTIAL,
  HELPER_NOT_FOUND,
  HELPER_SERVER,
  HOST_HELPER,
  hostConfigBytes,
  prepareCredentialsLaunch,
  writeDockerConfigFolder,
  writeHostConfig,
} from '../windows/docker-credentials-support.ts';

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

  /** Connects the folder `name` and waits until the connection has left a helper and the remote user's file in `home`; gives the window and the container. */
  async function connectedConfigured(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    home: string,
  ): Promise<{window: string; containerId: string}> {
    const window = await connectedWith(name, configuration);
    const containerId = await containerOf(name);
    await waitFor(
      `the credentials of the connection in ${home} of ${name}`,
      async () =>
        (await helpersOf(containerId)).length > 0 &&
        (await containerDockerFile(containerId, home)) !== undefined,
      60_000,
    );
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
        answer: JSON.parse(answered.stdout) as unknown,
      },
      {
        helpers: [earlier?.name],
        exit: 0,
        answer: HELPER_CREDENTIAL,
      },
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
    const ownFile = '/home/vscode/.dcfg/config.json';
    const ownBefore = (
      await docker('run', '--rm', own, 'stat', '-c', '%s %Y', ownFile)
    ).trim();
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
        ownFile: await stampOf(containerId, ownFile),
      });
    }
    deepStrictEqual(read, [
      {
        file: {mode: '644', owner: 'vscode:vscode', bytes: 74},
        helperMatches: true,
        helperOwner: ['root:root'],
        ownFile: undefined,
      },
      {
        file: {mode: '644', owner: 'vscode:vscode', bytes: 74},
        helperMatches: true,
        helperOwner: ['root:root'],
        ownFile: ownBefore,
      },
    ]);
  });
});
