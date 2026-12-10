import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  openWindowNames,
  reloadWindow,
  UBUNTU_IMAGE,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {removeContainers, setUserSetting} from '../windows/folder-windows.ts';
import {
  pageAddresses,
  notificationCentre,
  rememberPageAt,
} from '../windows/renderer.ts';
import {
  connectedWindow as attachConnected,
  pickedContainerAmong,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {hostListeningAddresses} from '../windows/host-listeners.ts';
import {
  connectedWindow,
  docker,
  logSince,
  serverProcessesOf,
  SETTLE_MILLISECONDS,
} from './resolve-support.ts';

/** The path of every non-empty file named `fileName` below `folder` on this machine, walked by the harness's own file tools, which every platform has. */
function nonEmptyFiles(folder: string, fileName: string): string[] {
  return readdirSync(folder, {recursive: true, encoding: 'utf8'})
    .filter(file => path.basename(file) === fileName)
    .map(file => path.join(folder, file))
    .filter(file => {
      const state = statSync(file);
      return state.isFile() && state.size > 0;
    });
}

/** The path of every non-empty file named `fileName` in container `containerId`. */
async function nonEmptyFilesIn(
  containerId: string,
  fileName: string,
): Promise<string[]> {
  const output = await docker(
    'exec',
    containerId,
    'sh',
    '-c',
    `find / -xdev -name ${fileName} -size +0 2>/dev/null || true`,
  );
  return output.split('\n').filter(line => line !== '');
}

/** The non-empty telemetry logs of the editor on this machine and of the server in container `containerId`. */
async function telemetryLogs(containerId: string): Promise<string[]> {
  return [
    ...nonEmptyFiles(variable('HARNESS_USER_DATA'), 'telemetry.log'),
    ...(await nonEmptyFilesIn(containerId, 'remoteTelemetry.log')),
  ];
}

describe('F-0502 the transport, the token and the log (card containers-43)', function () {
  this.timeout(900_000);

  it('positive control: an empty telemetry.log the row plants in the walk’s folder is not a log, and a non-empty one it plants there is the one the host-side walk returns', () => {
    const walk = variable('HARNESS_USER_DATA');
    const control = path.join(walk, 'ruling-11-control');
    mkdirSync(path.join(control, 'filled'), {recursive: true});
    try {
      // The walk's `size > 0` (dike's note on #3467): the empty file pins the strictness, where a walk that counts it (`>= 0`) fails here.
      writeFileSync(path.join(control, 'telemetry.log'), '');
      writeFileSync(path.join(control, 'filled', 'telemetry.log'), 'a byte');
      deepStrictEqual(nonEmptyFiles(walk, 'telemetry.log'), [
        path.join(control, 'filled', 'telemetry.log'),
      ]);
    } finally {
      rmSync(control, {recursive: true, force: true});
    }
  });

  it('F-0502 AC-15 (ruling-11): with telemetry.telemetryLevel all, the server starts with --telemetry-level off (R-28), and neither telemetry log gets a byte through connect, disconnect and recovery', async () => {
    await setUserSetting('telemetry.telemetryLevel', 'all');
    const {name, containerId, folder} = await connectedWindow('c43-telemetry');
    try {
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const [server] = await serverProcessesOf(containerId);
      const argv = server?.argv ?? [];
      const levelAt = argv.indexOf('--telemetry-level');
      const connected = await telemetryLogs(containerId);
      await docker('stop', '--time', '2', containerId);
      await docker('start', containerId);
      await reloadWindow(name);
      await connectedToContainer(name);
      const recovered = await telemetryLogs(containerId);
      await closeWindow(name);
      deepStrictEqual(
        {level: argv[levelAt + 1], connected, recovered},
        {level: 'off', connected: [], recovered: []},
      );
    } finally {
      await setUserSetting('telemetry.telemetryLevel', undefined);
      await removeContainers(folder);
    }
  });

  /** The preview lines that a connect of a new container on `image` logs, and the texts of the window's notifications that mention one. */
  async function previewOf(
    label: string,
    image?: string,
  ): Promise<{lines: string[]; shown: string[]}> {
    const mark = containersLog().length;
    const {name, folder} = await connectedWindow(
      label,
      image === undefined ? {} : {image},
    );
    try {
      const lines = logSince(mark).filter(line =>
        /Support for .* is in preview\./.test(line),
      );
      const shown = (await notificationCentre(name)).filter(text =>
        text.includes('preview'),
      );
      await closeWindow(name);
      return {lines, shown};
    } finally {
      await removeContainers(folder);
    }
  }

  /** The preview line that a creation or an attach on this engine's platform logs for Alpine or for base:ubuntu, if any. */
  async function expectedPreview(alpine: boolean): Promise<string[]> {
    const onArm = /^(aarch64|arm64)$/.test(
      (await docker('info', '--format', '{{.Architecture}}')).trim(),
    );
    if (onArm) {
      return [
        alpine
          ? 'Support for Alpine Linux ARM64 is in preview.'
          : 'Support for ARM64 is in preview.',
      ];
    }
    return alpine ? ['Support for Alpine Linux is in preview.'] : [];
  }

  it('F-0502 AC-17 (c43-preview-alpine): the connect that creates an Alpine container logs the platform’s one preview line (Support for Alpine Linux is in preview. on x64, Support for Alpine Linux ARM64 is in preview. on arm64) and shows nothing of it', async () => {
    deepStrictEqual(await previewOf('c43-preview-alpine'), {
      lines: await expectedPreview(true),
      shown: [],
    });
  });

  it('F-0502 AC-17 (c43-preview-ubuntu): the connect that creates a base:ubuntu container logs no preview line on x64 and Support for ARM64 is in preview. on arm64, and shows nothing of it', async () => {
    deepStrictEqual(await previewOf('c43-preview-ubuntu', UBUNTU_IMAGE), {
      lines: await expectedPreview(false),
      shown: [],
    });
  });

  it('F-0502 AC-17 (c43-preview-attach): attaching to a running Alpine container logs the platform’s one Alpine preview line (Support for Alpine Linux is in preview. on x64, Support for Alpine Linux ARM64 is in preview. on arm64) and shows nothing of it', async () => {
    const group = 'c43-preview-attach';
    const open = openWindowNames();
    const container = await started('c43-preview-attach-alpine', group);
    try {
      const mark = containersLog().length;
      const pagesBefore = await pageAddresses();
      await pickedContainerAmong('/c43-preview-attach-alpine');
      let attached = '';
      await waitFor(
        'the attach window to open',
        () => {
          attached =
            openWindowNames().find(
              each => each !== 'local' && !open.includes(each),
            ) ?? '';
          return Promise.resolve(attached !== '');
        },
        120_000,
      );
      const [fresh] = (await pageAddresses()).filter(
        address => !pagesBefore.includes(address),
      );
      if (fresh !== undefined) {
        await rememberPageAt(attached, fresh);
      }
      await attachConnected(attached, mark);
      const lines = logSince(mark).filter(line =>
        /Support for .* is in preview\./.test(line),
      );
      const shown = (await notificationCentre(attached)).filter(text =>
        text.includes('preview'),
      );
      await closeWindow(attached);
      deepStrictEqual(
        {container: container.length > 0, lines, shown},
        {container: true, lines: await expectedPreview(true), shown: []},
      );
    } finally {
      await removeGroup(group);
    }
  });

  it('F-0502 AC-42 (c43-forward): one forward listens on 127.0.0.1 on the local port the log reports for the server’s port, nothing else listens on it, the container publishes no port, and the window stays connected', async () => {
    const mark = containersLog().length;
    const {name, containerId, folder} = await connectedWindow('c43-forward');
    try {
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const forwards = logSince(mark).flatMap(line => {
        const match =
          /^forwarding local port (\d+) to container port (\d+)$/.exec(line);
        return match === null ? [] : [[Number(match[1]), Number(match[2])]];
      });
      const [hostPort = 0, containerPort = 0] = forwards[0] ?? [];
      const listeners = (await hostListeningAddresses()).filter(address =>
        address.endsWith(`:${String(hostPort)}`),
      );
      const published = await docker('port', containerId);
      await connectedToContainer(name);
      await closeWindow(name);
      // The forward takes the server's port number when it is free on the host, and another free port when it is
      // not, the log naming both; which one a run gets depends on the host's other sockets, so the row checks the
      // port the log reports.
      deepStrictEqual(
        {
          forwards: forwards.length,
          reported: containerPort > 0 && hostPort > 0,
          listeners,
          published,
        },
        {
          forwards: 1,
          reported: true,
          listeners: [`127.0.0.1:${String(hostPort)}`],
          published: '',
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('containers-43 (token-file): the server’s command line and environment hold no token value, and it reads the token from a file', async () => {
    const {name, containerId, folder} = await connectedWindow('c43-token-file');
    try {
      const tokenFile = await docker(
        'exec',
        containerId,
        'sh',
        '-c',
        "find / -name '*.token' -not -path '/proc/*' 2>/dev/null | head -n 1",
      );
      const token = await docker('exec', containerId, 'cat', tokenFile);
      const servers = await serverProcessesOf(containerId);
      const environments = await Promise.all(
        servers.map(server =>
          docker(
            'exec',
            containerId,
            'sh',
            '-c',
            `tr "\\0" "\\n" < /proc/${String(server.processId)}/environ`,
          ),
        ),
      );
      await closeWindow(name);
      deepStrictEqual(
        {
          servers: servers.length > 0,
          tokenLength: token.length > 0,
          inArguments: servers.some(server =>
            server.argv.some(word => word.includes(token)),
          ),
          inEnvironment: environments.some(text => text.includes(token)),
          fileOption: servers.some(server =>
            server.argv.includes('--connection-token-file'),
          ),
        },
        {
          servers: true,
          tokenLength: true,
          inArguments: false,
          inEnvironment: false,
          fileOption: true,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });
});
