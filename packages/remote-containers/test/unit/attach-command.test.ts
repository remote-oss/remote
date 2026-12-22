import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {decodeAuthority, type DecodedTarget} from 'lib-authority';
import {
  type AttachPicker,
  type AttachPorts,
  attachToContainerRow,
  attachToRunningContainer,
  attachToViewletContainer,
} from '../../src/attach/attach-command.ts';
import type {AttachItem} from '../../src/attach/containers.ts';
import {HOST_TEMPLATES} from '../../src/open/reopen.ts';
import type {HostRouteOutcome} from '../../src/open/reopen-ports.ts';
import {attachSourceOf, runningItemsOf} from '../../src/attach/containers.ts';
import {
  ATTACH_TRUST_KEY,
  ATTACH_TRUST_PAGE,
  type AttachWarningPorts,
  attachWarningAccepted,
  attachWarningConfirmed,
} from '../../src/attach/warning.ts';
import {wslRootOf} from '../../src/attach/payload.ts';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';

/** A container as `docker inspect` prints it. */
function inspected(
  name: string,
  image: string,
  identifier: string,
  status = 'running',
): Record<string, unknown> {
  return {
    ['Id']: identifier,
    Name: `/${name}`,
    Created: '2026-11-01T00:00:00Z',
    Config: {Image: image, Labels: {}},
    State: {Status: status},
  };
}

function fullId(digit: string): string {
  return digit.repeat(64);
}

/** An engine that answers `ps` with `ids` and `inspect` with `containers`. */
function engineOf(
  listed: readonly string[],
  containers: readonly unknown[],
  failures: {listing?: EngineRunOutcome; inspection?: EngineRunOutcome} = {},
): {engine: EngineHost; calls: string[][]} {
  const calls: string[][] = [];
  const engine: EngineHost = {
    run: argv => {
      calls.push([...argv]);
      if (argv[0] === 'ps') {
        return Promise.resolve(
          failures.listing ?? {
            kind: 'ran',
            status: 0,
            stdout: listed.map(each => `${each}\n`).join(''),
            stderr: '',
          },
        );
      }
      return Promise.resolve(
        failures.inspection ?? {
          kind: 'ran',
          status: 1,
          stdout: JSON.stringify(containers),
          stderr: 'Error: No such container',
        },
      );
    },
    spawn: () => Promise.resolve({kind: 'failed', detail: 'no spawn'}),
  };
  return {engine, calls};
}

const SIGNAL = new AbortController().signal;

describe('the running containers of the attach picker (card containers-162, brief-attach §2)', () => {
  it('F-0601 BR-3, AC-49: the items are the running containers, labelled with their names, described by image and id, in the collator’s order', async () => {
    const names = [
      'zeta',
      'Alpha',
      'beta-2',
      'beta_1',
      'beta-1',
      'alpha',
      '_x',
    ];
    const {engine, calls} = engineOf(
      names.map((name, position) => fullId(position.toString())),
      names.map((name, position) =>
        inspected(
          name,
          `img${position.toString()}:1`,
          fullId(position.toString()),
        ),
      ),
    );
    const items = await runningItemsOf(engine, SIGNAL);
    deepStrictEqual(
      [
        'failed' in items ? items : items.map(each => each.label),
        'failed' in items ? [] : items.map(each => each.description.length),
        calls[0],
      ],
      [
        ['/_x', '/alpha', '/Alpha', '/beta_1', '/beta-1', '/beta-2', '/zeta'],
        Array.from({length: 7}, () => 'imgN:1'.length + 1 + 64),
        ['ps', '-q', '--no-trunc', '--filter', 'status=running'],
      ],
    );
  });

  it('F-0601 7.E5, BR-2: a container that inspect no longer finds, and one that is not running by then, is left out', async () => {
    const {engine} = engineOf(
      [fullId('1'), fullId('2'), fullId('3')],
      [
        inspected('kept', 'a:1', fullId('1')),
        inspected('stopped', 'b:1', fullId('3'), 'exited'),
      ],
    );
    const items = await runningItemsOf(engine, SIGNAL);
    deepStrictEqual('failed' in items ? items : items.map(each => each.label), [
      '/kept',
    ]);
  });

  it('F-0601 7.E1: no running container gives an empty list and asks inspect nothing', async () => {
    const {engine, calls} = engineOf([], []);
    deepStrictEqual(
      [await runningItemsOf(engine, SIGNAL), calls.length],
      [[], 1],
    );
  });

  it('F-0601 7.E7: a listing that fails, in either query, is told with its first line', async () => {
    const psFailed = engineOf([], [], {
      listing: {kind: 'ran', status: 1, stdout: '', stderr: 'boom\nmore'},
    });
    const psSpawn = engineOf([], [], {
      listing: {kind: 'failed', detail: 'spawn docker ENOENT'},
    });
    const psSilent = engineOf([], [], {
      listing: {kind: 'ran', status: 2, stdout: '', stderr: ''},
    });
    const inspectGarbled = engineOf([fullId('1')], [], {
      inspection: {kind: 'ran', status: 0, stdout: 'x', stderr: ''},
    });
    const inspectSpawn = engineOf([fullId('1')], [], {
      inspection: {kind: 'failed', detail: 'killed'},
    });
    deepStrictEqual(
      await Promise.all(
        [psFailed, psSpawn, psSilent, inspectGarbled, inspectSpawn].map(scene =>
          runningItemsOf(scene.engine, SIGNAL),
        ),
      ),
      [
        {failed: 'boom'},
        {failed: 'spawn docker ENOENT'},
        {failed: 'docker ended with status 2'},
        {failed: 'docker inspect gave no containers'},
        {failed: 'killed'},
      ],
    );
  });
  it('F-0903 AC-19 (c165-source-part): a container by its id is its image, name and state as an attach needs them, and one that inspect does not find is none', async () => {
    const found = engineOf(
      [],
      [inspected('web', 'nginx:1', fullId('1'), 'exited')],
    );
    const missing = engineOf([], [], {
      inspection: {kind: 'ran', status: 1, stdout: '[]', stderr: 'no such'},
    });
    const unreachable = engineOf([], [], {
      inspection: {kind: 'failed', detail: 'no daemon'},
    });
    deepStrictEqual(
      [
        await attachSourceOf(found.engine, fullId('1'), SIGNAL),
        found.calls[0],
        await attachSourceOf(missing.engine, fullId('2'), SIGNAL),
        await attachSourceOf(unreachable.engine, fullId('3'), SIGNAL),
      ],
      [
        {
          image: 'nginx:1',
          name: 'web',
          containerId: fullId('1'),
          state: 'exited',
        },
        ['inspect', '--type', 'container', fullId('1')],
        undefined,
        undefined,
      ],
    );
  });
});

describe('the attach warning (card containers-162, brief-attach §7.1)', () => {
  function sceneOf(
    stored: unknown,
    answer: string | undefined,
  ): {
    shown: Array<[string, string, readonly string[]]>;
    opened: string[];
    writes: unknown[][];
    accepted(): Promise<boolean>;
    confirmed(): Promise<boolean>;
  } {
    const shown: Array<[string, string, readonly string[]]> = [];
    const opened: string[] = [];
    const writes: unknown[][] = [];
    const ports: AttachWarningPorts = {
      global: {
        get: key => (key === ATTACH_TRUST_KEY ? stored : undefined),
        update: (key, value) => {
          writes.push([key, value]);
          return Promise.resolve();
        },
      },
      show: (message, detail, buttons) => {
        shown.push([message, detail, buttons]);
        return Promise.resolve(answer);
      },
      openExternal: address => {
        opened.push(address);
        return Promise.resolve();
      },
      translate: template => template,
    };
    return {
      shown,
      opened,
      writes,
      accepted: () => attachWarningAccepted(ports),
      confirmed: () => attachWarningConfirmed(ports),
    };
  }

  it('F-0601 PRE-2, AC-10: Got It is kept in the profile, and a profile that kept it is not asked', async () => {
    const asked = sceneOf(undefined, 'Got It');
    const kept = sceneOf(true, undefined);
    deepStrictEqual(
      [
        await asked.accepted(),
        await kept.accepted(),
        asked.shown,
        asked.writes,
        kept.shown,
      ],
      [
        true,
        true,
        [
          [
            'Attaching to a container may execute arbitrary code.',
            'Only attach to a container if you trust its origin.',
            ['Got It', 'Learn More'],
          ],
        ],
        [[ATTACH_TRUST_KEY, true]],
        [],
      ],
    );
  });

  it('F-0601 AC-1 (c163-warning-confirmed): the confirming question is asked even when the profile kept Got It, keeps nothing, and is confirmed by Got It alone; Learn More opens the page and Cancel or Escape do not confirm', async () => {
    const kept = sceneOf(true, 'Got It');
    const learn = sceneOf(undefined, 'Learn More');
    const cancel = sceneOf(true, undefined);
    deepStrictEqual(
      [
        await kept.confirmed(),
        await learn.confirmed(),
        await cancel.confirmed(),
        kept.shown.length,
        kept.writes,
        learn.opened.length,
        cancel.shown.length,
      ],
      [true, false, false, 1, [], 1, 1],
    );
  });

  it('F-0601 PRE-2, AC-17: Learn More opens the page and ends the command, and Cancel or Escape ends it; neither keeps anything, and a stored value other than true does not count as accepted', async () => {
    const learn = sceneOf(undefined, 'Learn More');
    const cancel = sceneOf(undefined, undefined);
    const other = sceneOf('yes', 'Got It');
    deepStrictEqual(
      [
        await learn.accepted(),
        await cancel.accepted(),
        await other.accepted(),
        learn.opened,
        learn.writes,
        cancel.opened,
        cancel.writes,
      ],
      [false, false, true, [ATTACH_TRUST_PAGE], [], [], []],
    );
  });
});

describe('the attach command (card containers-162, brief-attach §2)', () => {
  const NGINX = inspected('web', 'nginx:1', fullId('a'));

  /** What the fakes saw and what a row steers. */
  interface Scene {
    events: string[];
    picked: AttachItem | undefined;
    filled: AttachItem[];
    warning: boolean;
    check: 'passed' | 'ignored' | 'stopped';
    /** Whether the Docker program starts, which opens the picker while the checks run. */
    spawns: boolean;
    /** Whether the picker that opened while the checks ran is no longer shown when they end. */
    hidden: boolean;
    engine: EngineHost | undefined;
    files: Record<string, string>;
    unreadable: boolean;
    opened: Array<[string, string | undefined]>;
    windows: string[];
    labels: Array<[DecodedTarget, string]>;
    modals: Array<[string, string, string]>;
    errors: string[];
    refused: boolean;
    recorded: string[];
    /** The remote the window is on, and what the editor's exec server for it comes to. */
    remote: string | undefined;
    route: HostRouteOutcome | undefined;
    /** The engine of the host a route reaches. */
    hostEngine: EngineHost | undefined;
  }

  function sceneOf(containers: readonly unknown[]): Scene {
    return {
      events: [],
      picked: undefined,
      filled: [],
      warning: true,
      check: 'passed',
      spawns: true,
      hidden: false,
      engine: engineOf(
        containers.map(each => (each as {Id: string}).Id),
        containers,
      ).engine,
      files: {},
      unreadable: false,
      opened: [],
      windows: [],
      labels: [],
      modals: [],
      errors: [],
      refused: false,
      recorded: [],
      remote: undefined,
      route: undefined,
      hostEngine: undefined,
    };
  }

  function portsOf(
    scene: Scene,
    pinned: Record<string, string> = {},
    distroRoot?: string,
  ): AttachPorts {
    const sink = new MemorySink();
    let shown = {open: false};
    return {
      warning: () => {
        scene.events.push('warning');
        return Promise.resolve(scene.warning);
      },
      engine: () => scene.engine,
      remoteName: () => scene.remote,
      hostRoute: () => {
        scene.events.push('hostRoute');
        return Promise.resolve(
          scene.route ?? {kind: 'refused', reason: 'no route'},
        );
      },
      routed: () => ({
        engine: () => {
          scene.events.push('routed engine');
          return scene.hostEngine;
        },
        checks: () => {
          scene.events.push('routed checks');
          return Promise.resolve('passed');
        },
      }),
      checks: (cancellation, started) => {
        scene.events.push('checks');
        if (scene.spawns) {
          started?.();
        }
        if (scene.hidden) {
          shown.open = false;
        }
        scene.events.push('checks end');
        return Promise.resolve(scene.check);
      },
      openPicker: (): AttachPicker => {
        scene.events.push('picker open');
        const state = {open: true};
        shown = state;
        return {
          isOpen: () => state.open,
          fill: items => {
            scene.events.push('picker fill');
            scene.filled.push(...items);
          },
          chosen: Promise.resolve(scene.picked),
          close: () => {
            scene.events.push('picker close');
          },
        };
      },
      showModal: (message, detail, button) => {
        scene.events.push('modal');
        scene.modals.push([message, detail, button]);
        return Promise.resolve();
      },
      showError: text => {
        scene.events.push('error');
        scene.errors.push(text);
      },
      configFiles: (image, name) => ({
        name: `/s/names/${name}.json`,
        image: `/s/images/${image.replaceAll(':', '%3a')}.json`,
      }),
      exists: file => Promise.resolve(file in scene.files),
      readText: file =>
        scene.unreadable
          ? Promise.reject(new Error('EACCES'))
          : Promise.resolve(scene.files[file] ?? ''),
      pinnedEngine: () => Promise.resolve(pinned),
      wslRoot: () => distroRoot,
      registerLabel: (decoded, suffix) => {
        scene.labels.push([decoded, suffix]);
      },
      recordPick: key => {
        scene.events.push('record');
        scene.recorded.push(key);
        return Promise.resolve();
      },
      openWindow: (authority, folder, target) => {
        scene.events.push('open');
        scene.opened.push([authority, folder]);
        scene.windows.push(target);
        return Promise.resolve(
          scene.refused ? {kind: 'rejected', reason: 'no'} : {kind: 'opened'},
        );
      },
      translate: template => template,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      cancellation: SIGNAL,
    };
  }

  async function attach(
    scene: Scene,
    pinned: Record<string, string> = {},
    distroRoot?: string,
  ): Promise<void> {
    await attachToRunningContainer(portsOf(scene, pinned, distroRoot));
  }

  it('F-0601 5.0, PRE-1, F-0101 AC-20: after the warning the picker opens, empty and busy, once the Docker program has started, before the checks end, and the list fills it', async () => {
    const scene = sceneOf([NGINX]);
    await attach(scene);
    deepStrictEqual(
      [scene.events, scene.filled.map(each => each.label)],
      [
        ['warning', 'checks', 'picker open', 'checks end', 'picker fill'],
        ['/web'],
      ],
    );
  });

  it('F-0601 PRE-1 (c): after a dialog’s Ignore the picker the dialog left open fills', async () => {
    const scene = sceneOf([NGINX]);
    scene.check = 'ignored';
    await attach(scene);
    deepStrictEqual(scene.events, [
      'warning',
      'checks',
      'picker open',
      'checks end',
      'picker fill',
    ]);
  });

  it('F-0601 PRE-1 (c): after a dialog’s Ignore a picker the editor closed under the dialog opens again and fills', async () => {
    const scene = sceneOf([NGINX]);
    scene.check = 'ignored';
    scene.hidden = true;
    await attach(scene);
    deepStrictEqual(
      [scene.events, scene.filled.map(each => each.label)],
      [
        [
          'warning',
          'checks',
          'picker open',
          'checks end',
          'picker open',
          'picker fill',
        ],
        ['/web'],
      ],
    );
  });

  it('F-0601 PRE-1: a picker the user dismissed while the checks passed stays dismissed, and nothing is listed', async () => {
    const scene = sceneOf([NGINX]);
    scene.hidden = true;
    await attach(scene);
    deepStrictEqual(scene.events, [
      'warning',
      'checks',
      'picker open',
      'checks end',
    ]);
  });

  it('F-0601 PRE-2: a warning that is not accepted ends the command before anything else', async () => {
    const scene = sceneOf([NGINX]);
    scene.warning = false;
    await attach(scene);
    deepStrictEqual(scene.events, ['warning']);
  });

  it('F-0601 PRE-1 (a), (b): no Docker program shows the check’s dialog and opens no picker', async () => {
    const scene = sceneOf([NGINX]);
    scene.engine = undefined;
    scene.spawns = false;
    scene.check = 'stopped';
    await attach(scene);
    deepStrictEqual(scene.events, ['warning', 'checks', 'checks end']);
  });

  it('F-0601 PRE-1 (c), (d), 7.E7: a check that stops closes the empty picker and lists nothing', async () => {
    const scene = sceneOf([NGINX]);
    scene.check = 'stopped';
    await attach(scene);
    deepStrictEqual(scene.events, [
      'warning',
      'checks',
      'picker open',
      'checks end',
      'picker close',
    ]);
  });

  it('F-0601 7.E1, BR-9: no running container closes the picker and shows S365 as a modal with OK', async () => {
    const scene = sceneOf([]);
    await attach(scene);
    deepStrictEqual(
      [scene.events, scene.modals],
      [
        [
          'warning',
          'checks',
          'picker open',
          'checks end',
          'picker close',
          'modal',
        ],
        [['', 'There are no running containers to attach to.', 'OK']],
      ],
    );
  });

  it('F-0601 7.E7: a listing that fails closes the picker and shows the engine’s words in a modal', async () => {
    const scene = sceneOf([]);
    scene.engine = engineOf([], [], {
      listing: {kind: 'ran', status: 1, stdout: '', stderr: 'denied'},
    }).engine;
    await attach(scene);
    deepStrictEqual(scene.modals, [
      ['Docker returned an error.', 'denied', 'OK'],
    ]);
  });

  it('F-0601 POST-2, BR-5: a dismissed picker opens nothing, and a pick opens a new window on the attached authority, registers the label first, and opens folderless without a file', async () => {
    const scene = sceneOf([NGINX]);
    await attach(scene);
    scene.picked = scene.filled[0];
    const again = sceneOf([NGINX]);
    again.picked = {
      label: '/web',
      description: '',
      containerId: fullId('a'),
      image: 'nginx:1',
      name: 'web',
    };
    await attach(again, {context: 'remote'});
    const [authority, folder] = again.opened[0] ?? ['', ''];
    const decoded = decodeAuthority(authority);
    deepStrictEqual(
      [
        scene.opened,
        'malformed' in decoded ? decoded : [decoded.family, folder],
        again.labels.map(each => each[1]),
        again.events.indexOf('open') > again.events.indexOf('picker fill'),
        scene.recorded,
        again.recorded,
        again.events.indexOf('record') < again.events.indexOf('open'),
      ],
      [
        [],
        ['attached-container', undefined],
        ['Container nginx:1 (web) @ remote'],
        true,
        [],
        ['["/web",{"settings":{"context":"remote"}}]'],
        true,
      ],
    );
  });

  it('F-0602 BR-1, E6, AC-27: the folder the applicable file names is where the window opens; the name’s file wins over the image’s; a file that is not absolute, unreadable, or absent gives a window with no folder', async () => {
    const outcomes: Array<string | undefined> = [];
    for (const files of [
      {
        '/s/names/web.json': '{"workspaceFolder":"/srv/n"}',
        '/s/images/nginx%3a1.json': '{"workspaceFolder":"/srv/i"}',
      },
      {'/s/images/nginx%3a1.json': '{"workspaceFolder":"/srv/i"}'},
      {'/s/names/web.json': '{"workspaceFolder":"srv"}'},
      {},
    ]) {
      const scene = sceneOf([NGINX]);
      scene.files = files;
      scene.picked = {
        label: '/web',
        description: '',
        containerId: fullId('a'),
        image: 'nginx:1',
        name: 'web',
      };
      await attach(scene);
      outcomes.push(scene.opened[0]?.[1]);
    }
    const broken = sceneOf([NGINX]);
    broken.files = {'/s/names/web.json': '{}'};
    broken.unreadable = true;
    broken.picked = {
      label: '/web',
      description: '',
      containerId: fullId('a'),
      image: 'nginx:1',
      name: 'web',
    };
    await attach(broken);
    outcomes.push(broken.opened[0]?.[1]);
    deepStrictEqual(outcomes, [
      '/srv/n',
      '/srv/i',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('F-0601 BR-8: a WSL window’s root and a refusal of the opener are carried; the refusal is only logged', async () => {
    const scene = sceneOf([NGINX]);
    scene.refused = true;
    scene.picked = {
      label: '/web',
      description: '',
      containerId: fullId('a'),
      image: 'nginx:1',
      name: 'web',
    };
    await attach(scene, {}, '\\\\wsl.localhost\\Ubuntu');
    const decoded = decodeAuthority(scene.opened[0]?.[0] ?? '');
    deepStrictEqual(
      [
        'malformed' in decoded
          ? decoded
          : Buffer.from(
              'payload' in decoded.target ? decoded.target.payload : '',
              'hex',
            ).toString('utf8'),
        scene.opened.length,
      ],
      ['{"containerName":"/web","cwd":"\\\\\\\\wsl.localhost\\\\Ubuntu"}', 1],
    );
  });

  /** A route to the host `engine-host`, as the editor's exec server for an SSH window gives it. */
  function routedTo(): HostRouteOutcome {
    const outer = decodeAuthority('ssh-remote+engine-host');
    if ('malformed' in outer) {
      throw new Error('the outer authority is malformed');
    }
    return {
      kind: 'routed',
      outer,
      host: {alias: 'engine-host'},
      ports: {},
    } as unknown as HostRouteOutcome;
  }

  const PICKED_WEB = {
    label: '/web',
    description: '',
    containerId: fullId('a'),
    image: 'nginx:1',
    name: 'web',
  };

  it('F-0601 AC-25 (c0601-ssh-attach-unit): in an SSH window the host is reached first, the picker lists the host’s containers through its engine and its checks, the authority nests the SSH one and the label ends @ host', async () => {
    const scene = sceneOf([]);
    scene.remote = 'ssh-remote';
    scene.route = routedTo();
    scene.hostEngine = engineOf([fullId('a')], [NGINX]).engine;
    scene.picked = PICKED_WEB;
    await attach(scene);
    const decoded = decodeAuthority(scene.opened[0]?.[0] ?? '');
    deepStrictEqual(
      [
        scene.events,
        scene.filled.map(each => each.label),
        scene.opened[0]?.[0].endsWith('@ssh-remote+engine-host'),
        'malformed' in decoded ? decoded : decoded.family,
        scene.labels.map(([, suffix]) => suffix),
        scene.windows,
      ],
      [
        [
          'hostRoute',
          'warning',
          'routed engine',
          'routed checks',
          'picker open',
          'picker fill',
          'record',
          'open',
        ],
        ['/web'],
        true,
        'attached-container',
        ['Container nginx:1 (web) @ engine-host'],
        ['new'],
      ],
    );
  });

  it('F-0601 AC-25: a refused host route shows one dialog with the reason, and nothing else runs', async () => {
    const scene = sceneOf([NGINX]);
    scene.remote = 'ssh-remote';
    scene.route = {kind: 'refused', reason: 'no exec server'};
    await attach(scene);
    deepStrictEqual(
      [scene.events, scene.modals, scene.opened],
      [
        ['hostRoute', 'modal'],
        [[HOST_TEMPLATES.refused, 'no exec server', 'OK']],
        [],
      ],
    );
  });

  it('F-0601 AC-25: a local window and a WSL window ask no host route and nest no authority', async () => {
    const seen: unknown[] = [];
    for (const remote of [undefined, 'wsl']) {
      const scene = sceneOf([NGINX]);
      scene.remote = remote;
      scene.picked = PICKED_WEB;
      await attach(scene);
      const decoded = decodeAuthority(scene.opened[0]?.[0] ?? '');
      seen.push([
        scene.events.includes('hostRoute'),
        scene.opened[0]?.[0].includes('@ssh-remote'),
        'malformed' in decoded ? decoded : 'outer' in decoded.target,
      ]);
    }
    deepStrictEqual(seen, [
      [false, false, false],
      [false, false, false],
    ]);
  });

  it('F-0601 BR-8: a WSL window’s authority gives the distro’s UNC root, and no other window gives one', () => {
    deepStrictEqual(
      [
        wslRootOf('wsl+Ubuntu-24.04'),
        wslRootOf('wsl+'),
        wslRootOf('dev-container+ab'),
        wslRootOf(undefined),
      ],
      ['\\\\wsl.localhost\\Ubuntu-24.04', undefined, undefined, undefined],
    );
  });

  it('F-0902 AC-7, AC-33, AC-46 (c165-row-part): attaching from a row shows the warning and the checks first, starts a container that is not running, and opens its window in the window asked', async () => {
    const stopped = sceneOf([NGINX]);
    const started: string[] = [];
    const ports = {
      ...portsOf(stopped),
      startContainer: (containerId: string) => {
        stopped.events.push('start');
        started.push(containerId);
        return Promise.resolve(true);
      },
    };
    await attachToContainerRow(
      ports,
      {image: 'nginx', name: 'web', containerId: 'id1', state: 'exited'},
      'current',
    );
    const running = sceneOf([NGINX]);
    await attachToContainerRow(
      {...portsOf(running), startContainer: () => Promise.resolve(false)},
      {image: 'nginx', name: 'web', containerId: 'id1', state: 'running'},
      'new',
    );
    deepStrictEqual(
      [
        stopped.events,
        started,
        stopped.windows,
        running.events,
        running.windows,
      ],
      [
        ['warning', 'checks', 'checks end', 'start', 'record', 'open'],
        ['id1'],
        ['current'],
        ['warning', 'checks', 'checks end', 'record', 'open'],
        ['new'],
      ],
    );
  });

  it('F-0902 AC-7, F-0601 PRE-1 (c165-source-stops-part): a warning that is not accepted, a check that stops, and a container that cannot be started each end the attach from a source before any window opens', async () => {
    const refused = sceneOf([NGINX]);
    refused.warning = false;
    const stopped = sceneOf([NGINX]);
    stopped.check = 'stopped';
    const noEngine = sceneOf([NGINX]);
    noEngine.engine = undefined;
    const failing = sceneOf([NGINX]);
    const source = {
      image: 'nginx',
      name: 'web',
      containerId: 'id1',
      state: 'exited',
    };
    for (const scene of [refused, stopped, noEngine, failing]) {
      await attachToContainerRow(
        {...portsOf(scene), startContainer: () => Promise.resolve(false)},
        source,
        'new',
      );
    }
    deepStrictEqual(
      [refused, stopped, noEngine, failing].map(scene => [
        scene.events,
        scene.windows,
      ]),
      [
        [['warning'], []],
        [['warning', 'checks', 'checks end'], []],
        [['warning', 'checks', 'checks end'], []],
        [['warning', 'checks', 'checks end'], []],
      ],
    );
  });
  it('F-0902 AC-7 (c165-no-engine-part): a running container is not attached to when no engine is held, after the warning and the checks', async () => {
    const scene = sceneOf([NGINX]);
    scene.engine = undefined;
    await attachToContainerRow(
      {...portsOf(scene), startContainer: () => Promise.resolve(true)},
      {image: 'nginx', name: 'web', containerId: 'id1', state: 'running'},
      'new',
    );
    deepStrictEqual(
      [scene.events, scene.windows],
      [['warning', 'checks', 'checks end'], []],
    );
  });
  it('F-0901 AC-13, F-0902 AC-8 (c165-folder-part): a folder of the history is opened as given, whatever folder the attach configuration names', async () => {
    const scene = sceneOf([NGINX]);
    scene.files['/s/names/web.json'] = '{"workspaceFolder": "/configured"}';
    await attachToContainerRow(
      {...portsOf(scene), startContainer: () => Promise.resolve(true)},
      {image: 'nginx', name: 'web', containerId: 'id1', state: 'running'},
      'new',
      '/work/b',
    );
    const configured = sceneOf([NGINX]);
    configured.files['/s/names/web.json'] =
      '{"workspaceFolder": "/configured"}';
    await attachToContainerRow(
      {...portsOf(configured), startContainer: () => Promise.resolve(true)},
      {image: 'nginx', name: 'web', containerId: 'id1', state: 'running'},
      'new',
    );
    deepStrictEqual(
      [
        scene.opened.map(each => each[1]),
        configured.opened.map(each => each[1]),
      ],
      [['/work/b'], ['/configured']],
    );
  });

  it('F-0603 AC-3, AC-21 (c3826-viewlet-attach): a row of Container Tools shows the warning and the checks first and opens a new window on the container its full id names, running or not', async () => {
    const running = sceneOf([NGINX]);
    await attachToViewletContainer(portsOf(running), fullId('a'));
    const exited = sceneOf([
      inspected('web', 'nginx:1', fullId('a'), 'exited'),
    ]);
    await attachToViewletContainer(portsOf(exited), fullId('a'));
    deepStrictEqual(
      [running.events, running.windows, exited.events, exited.windows],
      [
        ['warning', 'checks', 'checks end', 'record', 'open'],
        ['new'],
        ['warning', 'checks', 'checks end', 'record', 'open'],
        ['new'],
      ],
    );
  });

  it('F-0603 AC-9, AC-18, 7.E5 route A (c3826-viewlet-stops): a warning that is not accepted or a check that stops ends it before anything is inspected, and a container that is gone shows the message of a missing container as an error notification, with no modal, and opens nothing', async () => {
    const declined = sceneOf([NGINX]);
    declined.warning = false;
    await attachToViewletContainer(portsOf(declined), fullId('a'));
    const stopped = sceneOf([NGINX]);
    stopped.check = 'stopped';
    await attachToViewletContainer(portsOf(stopped), fullId('a'));
    const gone = sceneOf([]);
    await attachToViewletContainer(portsOf(gone), fullId('b'));
    deepStrictEqual(
      [
        declined.events,
        stopped.events,
        gone.windows,
        gone.modals,
        gone.errors,
        gone.events,
      ],
      [
        ['warning'],
        ['warning', 'checks', 'checks end'],
        [],
        [],
        [
          `Cannot attach to the container with name/id ${fullId('b')}, it no longer exists.`,
        ],
        ['warning', 'checks', 'checks end', 'error'],
      ],
    );
  });

  it('F-0603 AC-3 (c3826-viewlet-no-engine): no engine held ends it after the checks, with nothing opened', async () => {
    const scene = sceneOf([NGINX]);
    scene.engine = undefined;
    await attachToViewletContainer(portsOf(scene), fullId('a'));
    deepStrictEqual(
      [scene.events, scene.windows],
      [['warning', 'checks', 'checks end'], []],
    );
  });
});
