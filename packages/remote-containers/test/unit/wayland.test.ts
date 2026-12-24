import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type HostChannel} from 'lib-host';
import {localChannel} from 'lib-host/testing/local-channel';
import {
  describeHostScriptRuns,
  describePosixClientPaths,
} from '../../../../tools/platform-scope.ts';
import {
  mountWaylandSocketOf,
  waylandMountOf,
  waylandVariablesOf,
} from '../../src/relays/wayland.ts';

const NEVER = new AbortController().signal;

/** The mount a host with `environment` and the sockets `sockets` gives, the setting and the engine as the arguments say. */
function mountOf(
  environment: Record<string, string>,
  sockets: string[],
  options: {enabled?: boolean; engineSeesHostPaths?: boolean} = {},
): string | undefined {
  return waylandMountOf({
    environment,
    enabled: options.enabled ?? true,
    engineSeesHostPaths: options.engineSeesHostPaths ?? true,
    isSocket: file => sockets.includes(file),
    randomName: () => 'r4nd0m',
  });
}

const SOURCE = '/run/user/1000/wayland-0';
const TARGET = 'target=/tmp/vscode-wayland-r4nd0m.sock';

describe('the Wayland mount of a container (F-1008)', () => {
  it('F-1008 AC-38: an absolute WAYLAND_DISPLAY is the source, wherever it is', () => {
    deepStrictEqual(
      mountOf({WAYLAND_DISPLAY: '/tmp/elsewhere/sock'}, [
        '/tmp/elsewhere/sock',
      ]),
      `type=bind,source=/tmp/elsewhere/sock,${TARGET}`,
    );
  });

  describePosixClientPaths('the socket under XDG_RUNTIME_DIR', () => {
    it('F-1008 AC-2, AC-25: a host with a socket under XDG_RUNTIME_DIR binds it at a fresh path in /tmp', () => {
      deepStrictEqual(
        mountOf(
          {WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000'},
          [SOURCE],
        ),
        `type=bind,source=${SOURCE},${TARGET}`,
      );
    });

    it('F-1008 AC-3: an empty or unset WAYLAND_DISPLAY falls back to wayland-0 under XDG_RUNTIME_DIR', () => {
      deepStrictEqual(
        [
          mountOf({WAYLAND_DISPLAY: '', XDG_RUNTIME_DIR: '/run/user/1000'}, [
            SOURCE,
          ]),
          mountOf({XDG_RUNTIME_DIR: '/run/user/1000'}, [SOURCE]),
        ],
        [
          `type=bind,source=${SOURCE},${TARGET}`,
          `type=bind,source=${SOURCE},${TARGET}`,
        ],
      );
    });

    it('F-1008 AC-2: a comma or a quote in the host path is CSV-quoted, so that it adds no mount field', () => {
      deepStrictEqual(
        [
          mountOf({XDG_RUNTIME_DIR: '/run/user/1000'}, [
            '/run/user/1000/wayland-0',
          ]),
          mountOf({WAYLAND_DISPLAY: '/tmp/a,readonly/sock'}, [
            '/tmp/a,readonly/sock',
          ]),
          mountOf({WAYLAND_DISPLAY: '/tmp/a"b/sock'}, ['/tmp/a"b/sock']),
        ],
        [
          `type=bind,source=/run/user/1000/wayland-0,${TARGET}`,
          `type=bind,"source=/tmp/a,readonly/sock",${TARGET}`,
          `type=bind,"source=/tmp/a""b/sock",${TARGET}`,
        ],
      );
    });
  });

  it('F-1008 AC-13, AC-4: a name that is no socket, or a relative name with no XDG_RUNTIME_DIR, gives no mount', () => {
    deepStrictEqual(
      [
        mountOf({XDG_RUNTIME_DIR: '/run/user/1000'}, []),
        mountOf({WAYLAND_DISPLAY: 'wayland-0'}, [SOURCE]),
        mountOf({WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: ''}, [SOURCE]),
        mountOf({}, []),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-1008 AC-6, AC-14, AC-20: the setting off, or an engine that cannot see the path, gives no mount', () => {
    const environment = {XDG_RUNTIME_DIR: '/run/user/1000'};
    deepStrictEqual(
      [
        mountOf(environment, [SOURCE], {enabled: false}),
        mountOf(environment, [SOURCE], {engineSeesHostPaths: false}),
      ],
      [undefined, undefined],
    );
  });

  it('F-1008 AC-30: only the user’s own false turns the setting off; unset, true or anything else leaves it on', () => {
    deepStrictEqual(
      [undefined, true, false, 'false', 0].map(mountWaylandSocketOf),
      [true, true, false, true, true],
    );
  });
});

describeHostScriptRuns('the Wayland wiring of a session (F-1008)', () => {
  let folder = '';
  let lines: string[] = [];
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'wayland-'));
    lines = [];
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** A channel that runs for real with the folder `stand` first on its PATH, where there may be an `id` of a user's choosing. */
  function standingIn(stand: string): HostChannel {
    const real = localChannel({identity: 'here', platform: 'linux'});
    return {
      ...real,
      runScript: (request, onLine) =>
        real.runScript(
          {
            ...request,
            environment: {
              ...request.environment,
              PATH: `${stand}:${process.env.PATH ?? ''}`,
            },
          },
          onLine,
        ),
    };
  }

  /** The wiring of a mount at `/tmp/vscode-wayland-ab.sock` for a configuration that sets `containerEnv`, run for real. */
  function wiredWith(
    containerEnv: Record<string, unknown>,
    channel: HostChannel = localChannel({identity: 'here', platform: 'linux'}),
    runtimeBase = path.join(folder, 'base'),
  ) {
    return waylandVariablesOf(
      channel,
      '/tmp/vscode-wayland-ab.sock',
      containerEnv,
      NEVER,
      line => lines.push(line),
      runtimeBase,
    );
  }

  /** The line a wiring that was refused for an untrusted folder logs. */
  const REFUSED = 'no Wayland link was made (status 6)';

  /** The user's id as `id -u` says it. */
  const OWN_ID = String(process.getuid?.());

  it('F-1008 AC-24: a folder the configuration names as XDG_RUNTIME_DIR holds the link, the link points at the mount, and the session keeps that folder', async () => {
    const named = path.join(folder, 'runtime');
    mkdirSync(named);
    deepStrictEqual(
      [
        await wiredWith({XDG_RUNTIME_DIR: named}),
        readlinkSync(path.join(named, 'vscode-wayland-ab.sock')),
        lines,
      ],
      [
        {
          WAYLAND_DISPLAY: 'vscode-wayland-ab.sock',
          XDG_RUNTIME_DIR: named,
        },
        '/tmp/vscode-wayland-ab.sock',
        [],
      ],
    );
  });

  it('F-1008 AC-24: a link of an earlier session is made again over, and a folder the configuration names is used as it is, whatever its mode', async () => {
    const named = path.join(folder, 'runtime');
    mkdirSync(named, {mode: 0o777});
    symlinkSync('/tmp/old.sock', path.join(named, 'vscode-wayland-ab.sock'));
    chmodSync(named, 0o777);
    deepStrictEqual(
      [
        (await wiredWith({XDG_RUNTIME_DIR: named})).XDG_RUNTIME_DIR,
        readlinkSync(path.join(named, 'vscode-wayland-ab.sock')),
      ],
      [named, '/tmp/vscode-wayland-ab.sock'],
    );
  });

  it('F-1008 AC-24: with no XDG_RUNTIME_DIR the folder under the base named for the user’s id is made, mode 700, the user’s, a base that is not there is made open to every user and sticky, and one line names the folder', async () => {
    const variables = await wiredWith({});
    const user = path.join(folder, 'base', OWN_ID);
    deepStrictEqual(
      [
        variables,
        (lstatSync(user).mode & 0o777).toString(8),
        (lstatSync(path.join(folder, 'base')).mode & 0o7777).toString(8),
        readlinkSync(path.join(user, 'vscode-wayland-ab.sock')),
        lines,
      ],
      [
        {WAYLAND_DISPLAY: 'vscode-wayland-ab.sock', XDG_RUNTIME_DIR: user},
        '700',
        '1777',
        '/tmp/vscode-wayland-ab.sock',
        [
          `XDG_RUNTIME_DIR is not set for the container: the Wayland link is in ${user}`,
        ],
      ],
    );
  });

  it('F-1008 AC-24: a folder of the user’s own that is there already, mode 700 or 755, is used again, with the link made over', async () => {
    const user = path.join(folder, 'base', OWN_ID);
    mkdirSync(user, {recursive: true});
    chmodSync(user, 0o755);
    const first = await wiredWith({});
    const second = await wiredWith({});
    deepStrictEqual(
      [first.XDG_RUNTIME_DIR, second.XDG_RUNTIME_DIR],
      [user, user],
    );
  });

  it('F-1008 AC-24: a folder the group or others can write to, or a link in its place, is not used: no variables, and the reason logged', async () => {
    const user = path.join(folder, 'base', OWN_ID);
    mkdirSync(user, {recursive: true});
    const results = [];
    for (const mode of [0o770, 0o707, 0o777]) {
      chmodSync(user, mode);
      results.push(await wiredWith({}));
    }
    rmSync(user, {recursive: true});
    const elsewhere = path.join(folder, 'elsewhere');
    mkdirSync(elsewhere, {mode: 0o700});
    symlinkSync(elsewhere, user);
    results.push(await wiredWith({}));
    deepStrictEqual(
      [
        results,
        lines,
        existsSync(path.join(elsewhere, 'vscode-wayland-ab.sock')),
      ],
      [
        [{}, {}, {}, {}],
        Array.from({length: 4}, () => 'no Wayland link was made (status 6)'),
        false,
      ],
    );
  });

  it('F-1008 AC-24: a base that the group or others can write to without the sticky bit, or that is a link, or that another user owns, is not used: no variables', async () => {
    const stand = path.join(folder, 'stand');
    mkdirSync(stand);
    writeFileSync(path.join(stand, 'id'), '#!/bin/sh\necho 4242\n', {
      mode: 0o755,
    });
    const base = path.join(folder, 'base');
    mkdirSync(path.join(base, OWN_ID), {recursive: true, mode: 0o700});
    const results = [];
    for (const mode of [0o770, 0o707, 0o777]) {
      chmodSync(base, mode);
      results.push(await wiredWith({}));
    }
    chmodSync(base, 0o1777);
    results.push(
      (await wiredWith({})).XDG_RUNTIME_DIR,
      (await wiredWith({}, standingIn(stand))).XDG_RUNTIME_DIR,
    );
    chmodSync(base, 0o755);
    results.push((await wiredWith({})).XDG_RUNTIME_DIR);
    chmodSync(base, 0o770 | 0o1000);
    results.push((await wiredWith({})).XDG_RUNTIME_DIR);
    const real = path.join(folder, 'real');
    mkdirSync(path.join(real, OWN_ID), {recursive: true, mode: 0o700});
    const linked = path.join(folder, 'linked');
    symlinkSync(real, linked);
    results.push(await wiredWith({}, undefined, linked));
    deepStrictEqual(
      [results, lines],
      [
        [
          {},
          {},
          {},
          path.join(base, OWN_ID),
          undefined,
          path.join(base, OWN_ID),
          path.join(base, OWN_ID),
          {},
        ],
        [
          REFUSED,
          REFUSED,
          REFUSED,
          `XDG_RUNTIME_DIR is not set for the container: the Wayland link is in ${path.join(base, OWN_ID)}`,
          REFUSED,
          `XDG_RUNTIME_DIR is not set for the container: the Wayland link is in ${path.join(base, OWN_ID)}`,
          `XDG_RUNTIME_DIR is not set for the container: the Wayland link is in ${path.join(base, OWN_ID)}`,
          REFUSED,
        ],
      ],
    );
  });

  it('F-1008 AC-24: a base that root owns is used, one that another user owns is not, and a base that is a plain file is not', async () => {
    const stand = path.join(folder, 'stand');
    mkdirSync(stand);
    const base = path.join(folder, 'base');
    mkdirSync(path.join(base, OWN_ID), {recursive: true, mode: 0o700});
    chmodSync(base, 0o755);
    function owned(owner: number): void {
      writeFileSync(
        path.join(stand, 'ls'),
        `#!/bin/sh\n/bin/ls "$@" | awk '$NF ~ /\\/base$/ {$3 = ${String(owner)}} {print}'\n`,
        {mode: 0o755},
      );
    }
    owned(0);
    const root = (await wiredWith({}, standingIn(stand))).XDG_RUNTIME_DIR;
    owned(4242);
    const other = await wiredWith({}, standingIn(stand));
    const plain = path.join(folder, 'plain');
    writeFileSync(plain, '', {mode: 0o644});
    deepStrictEqual(
      [root, other, await wiredWith({}, undefined, plain), lines.slice(1)],
      [path.join(base, OWN_ID), {}, {}, [REFUSED, REFUSED]],
    );
  });

  it('F-1008 AC-24: a folder another user owns is not used, though its mode is 700: no variables', async () => {
    const stand = path.join(folder, 'stand');
    mkdirSync(stand);
    writeFileSync(path.join(stand, 'id'), '#!/bin/sh\necho 4242\n', {
      mode: 0o755,
    });
    mkdirSync(path.join(folder, 'base', '4242'), {recursive: true});
    deepStrictEqual(
      [await wiredWith({}, standingIn(stand)), lines],
      [{}, ['no Wayland link was made (status 6)']],
    );
  });

  it('F-1008 AC-24: a base that cannot be written, with no folder of the user’s in it, leaves the session with no variables', async function () {
    if (process.getuid?.() === 0) {
      this.skip();
    }
    const base = path.join(folder, 'base');
    mkdirSync(base, {mode: 0o555});
    deepStrictEqual(
      [await wiredWith({}), lines],
      [{}, ['no Wayland link was made (status 3)']],
    );
  });

  it('F-1008 AC-24: a named folder that cannot be written ends with its status, a link that cannot be made with another, and neither leaves variables', async function () {
    if (process.getuid?.() === 0) {
      this.skip();
    }
    const closed = path.join(folder, 'closed');
    mkdirSync(closed, {mode: 0o555});
    deepStrictEqual(
      [
        await wiredWith({XDG_RUNTIME_DIR: closed}),
        await waylandVariablesOf(
          localChannel({identity: 'here', platform: 'linux'}),
          `/tmp/${'a'.repeat(300)}`,
          {XDG_RUNTIME_DIR: folder},
          NEVER,
          line => lines.push(line),
        ),
        lines,
      ],
      [
        {},
        {},
        [
          'no Wayland link was made (status 4)',
          'no Wayland link was made (status 5)',
        ],
      ],
    );
  });

  it('F-1008 AC-24: a link of an earlier session that points at a folder is replaced, and nothing is made inside that folder', async () => {
    const named = path.join(folder, 'runtime');
    const earlier = path.join(folder, 'earlier');
    mkdirSync(named);
    mkdirSync(earlier);
    symlinkSync(earlier, path.join(named, 'vscode-wayland-ab.sock'));
    await wiredWith({XDG_RUNTIME_DIR: named});
    deepStrictEqual(
      [
        readlinkSync(path.join(named, 'vscode-wayland-ab.sock')),
        existsSync(path.join(earlier, 'vscode-wayland-ab.sock')),
      ],
      ['/tmp/vscode-wayland-ab.sock', false],
    );
  });

  it('F-1008 AC-8: a configuration that names its own WAYLAND_DISPLAY gets no variable and no link', async () => {
    const named = path.join(folder, 'runtime');
    mkdirSync(named);
    deepStrictEqual(
      [
        await wiredWith({WAYLAND_DISPLAY: 'mine', XDG_RUNTIME_DIR: named}),
        existsSync(path.join(named, 'vscode-wayland-ab.sock')) ||
          lstatSync(path.join(named, 'vscode-wayland-ab.sock'), {
            throwIfNoEntry: false,
          }) !== undefined,
      ],
      [{}, false],
    );
  });

  it('F-1008 AC-24: a folder that holds the mount itself, such as /tmp, needs no link and gets none', async () => {
    deepStrictEqual(
      [
        await waylandVariablesOf(
          localChannel({identity: 'here', platform: 'linux'}),
          `${folder}/vscode-wayland-ab.sock`,
          {XDG_RUNTIME_DIR: folder},
          NEVER,
          () => undefined,
        ),
        existsSync(path.join(folder, 'vscode-wayland-ab.sock')),
      ],
      [
        {WAYLAND_DISPLAY: 'vscode-wayland-ab.sock', XDG_RUNTIME_DIR: folder},
        false,
      ],
    );
  });

  it('F-1008 AC-24: a folder that is not there leaves the session with no Wayland variables', async () => {
    deepStrictEqual(
      await wiredWith({XDG_RUNTIME_DIR: path.join(folder, 'missing')}),
      {},
    );
  });
});
