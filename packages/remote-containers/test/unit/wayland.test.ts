import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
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

  it('F-1008 AC-38: an absolute WAYLAND_DISPLAY is the source, wherever it is', () => {
    deepStrictEqual(
      mountOf({WAYLAND_DISPLAY: '/tmp/elsewhere/sock'}, [
        '/tmp/elsewhere/sock',
      ]),
      `type=bind,source=/tmp/elsewhere/sock,${TARGET}`,
    );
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
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'wayland-'));
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** The wiring of a mount at `/tmp/vscode-wayland-ab.sock` for a configuration that sets `containerEnv`, run for real. */
  function wiredWith(containerEnv: Record<string, unknown>) {
    return waylandVariablesOf(
      localChannel({identity: 'here', platform: 'linux'}),
      '/tmp/vscode-wayland-ab.sock',
      containerEnv,
      NEVER,
    );
  }

  it('F-1008 AC-24: a folder the configuration names as XDG_RUNTIME_DIR holds the link, and the session keeps that folder', async () => {
    const named = path.join(folder, 'runtime');
    mkdirSync(named);
    deepStrictEqual(
      [
        await wiredWith({XDG_RUNTIME_DIR: named}),
        readlinkSync(path.join(named, 'vscode-wayland-ab.sock')),
      ],
      [
        {
          WAYLAND_DISPLAY: 'vscode-wayland-ab.sock',
          XDG_RUNTIME_DIR: named,
        },
        '/tmp/vscode-wayland-ab.sock',
      ],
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
