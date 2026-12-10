import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import path from 'node:path';
import {docker} from '../windows/dev-containers-view.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  isOpen,
  waitFor,
  windowNames,
  devContainersOf,
  reloadWindow,
  connectedToContainer,
  reopenInContainer,
  runLabelArguments,
  variable,
} from '../windows/harness.ts';

/** How long a file written by a lifecycle command is waited for in the container, in milliseconds. */
const FILE_MILLISECONDS = 90_000;

/** The text of `file` in container `containerId`, once it exists. */
async function textOfFile(containerId: string, file: string): Promise<string> {
  await waitFor(
    `${file} to exist in the container`,
    async () =>
      (await docker(
        'exec',
        containerId,
        'sh',
        '-c',
        `test -f ${file} && echo y`,
      ).catch(() => '')) === 'y',
    FILE_MILLISECONDS,
  );
  return docker('exec', containerId, 'cat', file);
}

/** Fails naming the windows an earlier row left open, so that a leak costs one row and not a wait in each row after it. */
function noWindowLeft(): void {
  const left = windowNames().filter(each => each !== 'local' && isOpen(each));
  if (left.length > 0) {
    throw new Error(`windows left open by an earlier row: ${left.join(', ')}`);
  }
}

/** The variable names the commands of a connection record. */
const RECORDED =
  'DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|REMOTE_CONTAINERS_DISPLAY_SOCK|REMOTE_CONTAINERS_SOCKETS';

/** A command that records the display variables it sees into `file`, sorted, one `NAME=value` a line. */
function recording(file: string): string {
  return `env | grep -E '^(${RECORDED})=' | sort > ${file}`;
}

/** The recorded variables of `file`, by name. */
async function variablesOf(
  containerId: string,
  file: string,
): Promise<Record<string, string>> {
  const text = await textOfFile(containerId, file);
  return Object.fromEntries(
    text
      .split('\n')
      .filter(line => line !== '')
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}

/**
 * The entries of `REMOTE_CONTAINERS_SOCKETS` that belong to the display forwarding. The array is shared with the other
 * forwarded services' sockets (F-1008 POST-2), the SSH agent's relay among them when the host has an agent, so a row
 * reads the X11 relay sockets and any Wayland socket only.
 */
function displaySocketsIn(sockets: string | undefined): string[] {
  const listed = sockets === undefined ? [] : (JSON.parse(sockets) as string[]);
  return listed.filter(
    entry => entry.startsWith('/tmp/.X11-unix/') || entry.includes('wayland'),
  );
}

/**
 * The client of an X server, for the server's own `node`: it sends the setup request of the X protocol to the socket in its
 * argument and prints the first byte of the answer, 1 for a connection the server accepts and 0 for one it refuses: either
 * is a live X server behind the relay.
 */
const X_CLIENT = `const net = require('net');
const socket = net.connect(process.argv[1], () => {
  socket.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
});
socket.once('data', data => {
  process.stdout.write(String(data[0]));
  socket.end();
});
socket.on('error', error => {
  process.stdout.write('error ' + error.code);
});`;

/** A user other than the remote user, which has no right to the relay's socket: nobody, by its id. */
const OTHER_USER = '65534';

/** The client of a Wayland socket, which prints what the server behind it echoes of 'ping'. */
const WAYLAND_CLIENT = `const net = require('net');
const socket = net.connect(process.argv[1], () => socket.write('ping'));
socket.once('data', data => {
  process.stdout.write(data.toString());
  socket.end();
});
socket.on('error', error => {
  process.stdout.write('error ' + error.code);
});`;

/** The server's own `node` in a container, as the remote user. */
async function nodeIn(containerId: string): Promise<string> {
  return docker(
    'exec',
    '--user',
    'node',
    containerId,
    'sh',
    '-c',
    'for file in "$HOME"/.*/bin/*/node; do [ -x "$file" ] && echo "$file" && break; done',
  );
}

/** The text `argv` prints in `containerId` as `user`, or `none` when it fails. */
async function printed(
  containerId: string,
  user: string,
  ...argv: string[]
): Promise<string> {
  return docker('exec', '--user', user, containerId, ...argv).catch(
    () => 'none',
  );
}

/** Builds an image from the run's with `lines` after its `FROM`, and gives its tag. */
async function imageWith(label: string, lines: string[]): Promise<string> {
  const context = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [`FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`, ...lines, ''].join('\n'),
  );
  const imageTag = `${label}:${variable('HARNESS_RUN_ID')}`;
  await docker('build', '--tag', imageTag, ...runLabelArguments(), context);
  return imageTag;
}

/** Opens a window on `folder`, reopens it in its container and gives the container's id; `afterwards` runs, then all ends. */
async function withContainer<Result>(
  name: string,
  configuration: Record<string, unknown>,
  body: (
    containerId: string,
    folder: string,
    window: string,
  ) => Promise<Result>,
): Promise<Result> {
  const folder = devContainerFolder(name, {
    remoteUser: 'node',
    ...configuration,
  });
  const window = await openFolderWindow(folder);
  try {
    await reopenInContainer(window);
    const [containerId = ''] = await devContainersOf(folder);
    return await body(containerId, folder, window);
  } finally {
    await closeWindow(window).catch(() => undefined);
    await removeContainers(folder);
  }
}

describe('Dev Containers: display forwarding (card containers-184, F-1008)', function () {
  this.timeout(900_000);
  beforeEach(noWindowLeft);

  const wayland = process.env.WAYLAND_DISPLAY ?? '';
  let server: Server | undefined;

  before(async () => {
    mkdirSync(path.dirname(wayland), {recursive: true});
    rmSync(wayland, {force: true});
    server = createServer(socket => {
      socket.on('data', data => {
        socket.write(data);
      });
      socket.on('error', () => undefined);
    });
    await new Promise<void>(resolve => {
      server?.listen(wayland, resolve);
    });
  });

  after(() => {
    server?.close();
    rmSync(wayland, {force: true});
  });

  it('F-1008 AC-1, AC-2, AC-25, AC-27, F-0403 AC-11 (c184-both): a host with an X display and a Wayland socket gives the container the relay X0 and a mount at a fresh path, and the three lifecycle commands see the wiring, which reaches both servers', async () => {
    const outcome = await withContainer(
      'c184-both',
      {
        postCreateCommand: recording('/tmp/c184-create'),
        postStartCommand: recording('/tmp/c184-start'),
        postAttachCommand: recording('/tmp/c184-attach'),
      },
      async containerId => {
        const create = await variablesOf(containerId, '/tmp/c184-create');
        const start = await variablesOf(containerId, '/tmp/c184-start');
        const attach = await variablesOf(containerId, '/tmp/c184-attach');
        const node = await nodeIn(containerId);
        const mounts = JSON.parse(
          await docker('inspect', '-f', '{{json .Mounts}}', containerId),
        ) as Array<{Type: string; Source: string; Destination: string}>;
        const mount = mounts.find(
          each =>
            each.Type === 'bind' &&
            each.Destination.startsWith('/tmp/vscode-wayland-'),
        );
        const linkTarget = await printed(
          containerId,
          'node',
          'sh',
          '-c',
          `readlink "${attach.XDG_RUNTIME_DIR ?? ''}/${attach.WAYLAND_DISPLAY ?? ''}"`,
        );
        return {
          same: [create, start].every(
            each => JSON.stringify(each) === JSON.stringify(attach),
          ),
          display: attach.DISPLAY,
          displaySocket: attach.REMOTE_CONTAINERS_DISPLAY_SOCK,
          sockets: displaySocketsIn(attach.REMOTE_CONTAINERS_SOCKETS),
          isSocket: await printed(
            containerId,
            'node',
            'sh',
            '-c',
            'test -S /tmp/.X11-unix/X0 && echo yes',
          ),
          x11Answer: await printed(
            containerId,
            'node',
            node,
            '-e',
            X_CLIENT,
            '/tmp/.X11-unix/X0',
          ),
          x11Entry: await printed(
            containerId,
            'node',
            'stat',
            '-c',
            '%F %a %U',
            '/tmp/.X11-unix/X0',
          ),
          otherUserRuns: await printed(
            containerId,
            OTHER_USER,
            node,
            '-e',
            'process.stdout.write("runs")',
          ),
          otherUserAnswer: await printed(
            containerId,
            OTHER_USER,
            node,
            '-e',
            X_CLIENT,
            '/tmp/.X11-unix/X0',
          ),
          mountSource: mount?.Source,
          mountPath: /^\/tmp\/vscode-wayland-[0-9a-f-]{36}\.sock$/.test(
            mount?.Destination ?? '',
          ),
          waylandDisplay:
            attach.WAYLAND_DISPLAY === path.basename(mount?.Destination ?? ''),
          runtimeDirectory: /^\/tmp\/user\/\d+$/.test(
            attach.XDG_RUNTIME_DIR ?? '',
          ),
          linkTarget: linkTarget === mount?.Destination,
          waylandAnswer: await printed(
            containerId,
            'node',
            node,
            '-e',
            WAYLAND_CLIENT,
            `${attach.XDG_RUNTIME_DIR ?? ''}/${attach.WAYLAND_DISPLAY ?? ''}`,
          ),
        };
      },
    );
    deepStrictEqual(outcome, {
      same: true,
      display: ':0',
      displaySocket: '/tmp/.X11-unix/X0',
      sockets: ['/tmp/.X11-unix/X0'],
      isSocket: 'yes',
      x11Answer: '1',
      x11Entry: 'socket 600 node',
      otherUserRuns: 'runs',
      otherUserAnswer: 'error EACCES',
      mountSource: wayland,
      mountPath: true,
      waylandDisplay: true,
      runtimeDirectory: true,
      linkTarget: true,
      waylandAnswer: 'ping',
    });
  });

  it('F-1008 AC-6, AC-30 (c184-setting-off): with the setting false in the user’s settings the container has no Wayland mount and no Wayland variable, and X11 is forwarded as before', async () => {
    await setUserSetting('dev.containers.mountWaylandSocket', false);
    try {
      const outcome = await withContainer(
        'c184-setting-off',
        {postStartCommand: recording('/tmp/c184-env')},
        async containerId => {
          const seen = await variablesOf(containerId, '/tmp/c184-env');
          return {
            binds: await docker(
              'inspect',
              '-f',
              '{{range .Mounts}}{{if eq .Type "bind"}}{{.Destination}} {{end}}{{end}}',
              containerId,
            ),
            wayland: 'WAYLAND_DISPLAY' in seen,
            runtimeDirectory: 'XDG_RUNTIME_DIR' in seen,
            display: seen.DISPLAY,
          };
        },
      );
      deepStrictEqual(outcome, {
        binds: '/workspaces/c184-setting-off',
        wayland: false,
        runtimeDirectory: false,
        display: ':0',
      });
    } finally {
      await setUserSetting('dev.containers.mountWaylandSocket', undefined);
    }
  });

  it('F-1008 AC-7 (c184-display-named): a configuration that sets DISPLAY itself gets no relay, no relay variable and no display entry in the sockets list, its own value, and the Wayland forwarding as before', async () => {
    const outcome = await withContainer(
      'c184-display-named',
      {
        containerEnv: {DISPLAY: ':5'},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => {
        const seen = await variablesOf(containerId, '/tmp/c184-env');
        return {
          display: seen.DISPLAY,
          displaySocket: 'REMOTE_CONTAINERS_DISPLAY_SOCK' in seen,
          sockets: displaySocketsIn(seen.REMOTE_CONTAINERS_SOCKETS),
          x11Entries: await printed(
            containerId,
            'root',
            'sh',
            '-c',
            'ls /tmp/.X11-unix 2>/dev/null | wc -l',
          ),
          wayland: typeof seen.WAYLAND_DISPLAY,
        };
      },
    );
    deepStrictEqual(outcome, {
      display: ':5',
      displaySocket: false,
      sockets: [],
      x11Entries: '0',
      wayland: 'string',
    });
  });

  it('F-1008 AC-8 (c184-wayland-named): a configuration that sets WAYLAND_DISPLAY itself still gets the mount, but no remap and no link, and its own value', async () => {
    const outcome = await withContainer(
      'c184-wayland-named',
      {
        containerEnv: {WAYLAND_DISPLAY: 'mine'},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => {
        const seen = await variablesOf(containerId, '/tmp/c184-env');
        return {
          wayland: seen.WAYLAND_DISPLAY,
          runtimeDirectory: 'XDG_RUNTIME_DIR' in seen,
          mounted: (
            await docker(
              'inspect',
              '-f',
              '{{range .Mounts}}{{.Destination}} {{end}}',
              containerId,
            )
          ).includes('/tmp/vscode-wayland-'),
          home: await printed(
            containerId,
            'root',
            'sh',
            '-c',
            'ls /tmp/user 2>/dev/null | wc -l',
          ),
        };
      },
    );
    deepStrictEqual(outcome, {
      wayland: 'mine',
      runtimeDirectory: false,
      mounted: true,
      home: '0',
    });
  });

  /** What a configuration that names the folder `runtime` as XDG_RUNTIME_DIR leaves: the session's variables, whether the name in the folder is a link, and what a client reaches through it. */
  async function namedRuntime(name: string, runtime: string) {
    return withContainer(
      name,
      {
        containerEnv: {XDG_RUNTIME_DIR: runtime},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => {
        const seen = await variablesOf(containerId, '/tmp/c184-env');
        const through = `${seen.XDG_RUNTIME_DIR ?? ''}/${seen.WAYLAND_DISPLAY ?? ''}`;
        return {
          runtimeDirectory: seen.XDG_RUNTIME_DIR,
          link: await printed(
            containerId,
            'node',
            'sh',
            '-c',
            `test -L "${through}" && echo link`,
          ),
          answer: await printed(
            containerId,
            'node',
            await nodeIn(containerId),
            '-e',
            WAYLAND_CLIENT,
            through,
          ),
        };
      },
    );
  }

  it('F-1008 AC-24 (c184-runtime-named): a configuration that names an existing XDG_RUNTIME_DIR keeps it, and the link goes there', async () => {
    deepStrictEqual(await namedRuntime('c184-runtime-home', '/home/node'), {
      runtimeDirectory: '/home/node',
      link: 'link',
      answer: 'ping',
    });
  });

  it('F-1008 AC-24 (c184-runtime-tmp): with /tmp as XDG_RUNTIME_DIR the mount itself is the name in the folder, and it answers', async () => {
    deepStrictEqual(await namedRuntime('c184-runtime-tmp', '/tmp'), {
      runtimeDirectory: '/tmp',
      link: 'none',
      answer: 'ping',
    });
  });

  it('F-1008 AC-11 (c184-reload): a window reload gets a relay of its own with the next number, and the earlier name stays', async () => {
    const outcome = await withContainer(
      'c184-reload',
      {postAttachCommand: 'printf "%s\\n" "$DISPLAY" >> /tmp/c184-displays'},
      async (containerId, folder, window) => {
        await textOfFile(containerId, '/tmp/c184-displays');
        await reloadWindow(window);
        await connectedToContainer(window);
        const second = await printed(
          containerId,
          'node',
          'sh',
          '-c',
          'while [ "$(wc -l < /tmp/c184-displays)" -lt 2 ]; do sleep 1; done; cat /tmp/c184-displays',
        );
        return {
          displays: second.split('\n'),
          names: await printed(
            containerId,
            'node',
            'sh',
            '-c',
            'ls /tmp/.X11-unix | tr "\\n" " "',
          ),
        };
      },
    );
    deepStrictEqual(outcome, {displays: [':0', ':1'], names: 'X0 X1'});
  });

  it('F-1008 AC-21 (c184-folder-root-owned): an image whose /tmp/.X11-unix is root’s with mode 755 gets no relay, and the window still connects with the folder as it was', async () => {
    const image = await imageWith('c184-root-folder', [
      'USER root',
      'RUN mkdir -p /tmp/.X11-unix && chown root:root /tmp/.X11-unix && chmod 755 /tmp/.X11-unix',
    ]);
    const outcome = await withContainer(
      'c184-folder-root-owned',
      {image, postStartCommand: recording('/tmp/c184-env')},
      async containerId => {
        const seen = await variablesOf(containerId, '/tmp/c184-env');
        return {
          folder: await printed(
            containerId,
            'root',
            'stat',
            '-c',
            '%U %a',
            '/tmp/.X11-unix',
          ),
          entries: await printed(
            containerId,
            'root',
            'sh',
            '-c',
            'ls /tmp/.X11-unix | wc -l',
          ),
          display: 'DISPLAY' in seen,
          displaySocket: 'REMOTE_CONTAINERS_DISPLAY_SOCK' in seen,
        };
      },
    );
    deepStrictEqual(outcome, {
      folder: 'root 755',
      entries: '0',
      display: false,
      displaySocket: false,
    });
  });

  it('F-1008 AC-26 (c184-x0-taken): an image whose /tmp/.X11-unix holds a plain file X0 gets its relay at X1, and X0 is left as it was', async () => {
    const image = await imageWith('c184-x0-taken', [
      'USER root',
      'RUN mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix && echo image > /tmp/.X11-unix/X0',
    ]);
    const outcome = await withContainer(
      'c184-x0-taken',
      {image, postStartCommand: recording('/tmp/c184-env')},
      async containerId => {
        const seen = await variablesOf(containerId, '/tmp/c184-env');
        return {
          display: seen.DISPLAY,
          socket: seen.REMOTE_CONTAINERS_DISPLAY_SOCK,
          original: await printed(
            containerId,
            'root',
            'cat',
            '/tmp/.X11-unix/X0',
          ),
          relay: await printed(
            containerId,
            'node',
            'stat',
            '-c',
            '%F %a %U',
            '/tmp/.X11-unix/X1',
          ),
        };
      },
    );
    deepStrictEqual(outcome, {
      display: ':1',
      socket: '/tmp/.X11-unix/X1',
      original: 'image',
      relay: 'socket 600 node',
    });
  });

  it('F-1008 AC-28, AC-31, AC-32 (c184-env-forms): DISPLAY from the host’s own value gets no relay, a remoteEnv DISPLAY is the session’s but the relay is still made, and an empty containerEnv DISPLAY forwards as usual', async () => {
    const resolved = await withContainer(
      'c184-localenv',
      {
        containerEnv: {DISPLAY: '${localEnv:DISPLAY}'},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => variablesOf(containerId, '/tmp/c184-env'),
    );
    const remote = await withContainer(
      'c184-remoteenv',
      {
        remoteEnv: {DISPLAY: ':42'},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => variablesOf(containerId, '/tmp/c184-env'),
    );
    const empty = await withContainer(
      'c184-empty',
      {
        containerEnv: {DISPLAY: ''},
        postStartCommand: recording('/tmp/c184-env'),
      },
      async containerId => variablesOf(containerId, '/tmp/c184-env'),
    );
    deepStrictEqual(
      [
        [resolved.DISPLAY, 'REMOTE_CONTAINERS_DISPLAY_SOCK' in resolved],
        [remote.DISPLAY, remote.REMOTE_CONTAINERS_DISPLAY_SOCK],
        [empty.DISPLAY, empty.REMOTE_CONTAINERS_DISPLAY_SOCK],
      ],
      [
        [process.env.DISPLAY, false],
        [':42', '/tmp/.X11-unix/X0'],
        [':0', '/tmp/.X11-unix/X0'],
      ],
    );
  });

  it('F-1008 AC-29 (c184-label-display): a DISPLAY in the image’s metadata label is not the configuration’s own, so the relay is made', async () => {
    const image = await imageWith('c184-label-display', [
      `LABEL devcontainer.metadata='${JSON.stringify([{containerEnv: {DISPLAY: ':7'}}])}'`,
    ]);
    const outcome = await withContainer(
      'c184-label-display',
      {image, postStartCommand: recording('/tmp/c184-env')},
      async containerId => variablesOf(containerId, '/tmp/c184-env'),
    );
    deepStrictEqual(
      [outcome.DISPLAY, outcome.REMOTE_CONTAINERS_DISPLAY_SOCK],
      [':0', '/tmp/.X11-unix/X0'],
    );
  });
});
