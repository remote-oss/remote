import {deepStrictEqual} from 'node:assert';
import {historyOf, withFolderRemoved} from '../../src/attach/folder-history.ts';
import type {ListedContainer} from '../../src/explorer/listed-containers.ts';
import {
  type RowIcon,
  type TargetGroup,
  targetsTreeOf,
  type TargetRow,
  type TargetsInput,
  recordedFolderOf,
  type WelcomeKey,
} from '../../src/explorer/targets-model.ts';

const FIXED_NOW = Date.parse('2026-10-15T12:00:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const ONE_DAY = 24 * HOUR;
const DEV_LABELS = {'devcontainer.local_folder': '/home/u/proj'};

let counter = 0;

/** A container with `changes` over a running one that never exited; every call gets its own id. */
function container(changes: Partial<ListedContainer> = {}): ListedContainer {
  counter += 1;
  return {
    id: `id${String(counter).padStart(4, '0')}`,
    name: `name${String(counter)}`,
    image: 'alpine:latest',
    state: 'running',
    createdAt: FIXED_NOW - 10 * ONE_DAY,
    startedAt: FIXED_NOW - 5 * MINUTE,
    finishedAt: undefined,
    labels: {},
    binds: [],
    volumes: [],
    ...changes,
  };
}

/** The input for `containers`, with `changes` over a window that holds no connection and no folder. */
function inputOf(
  containers: TargetsInput['containers'],
  changes: Partial<TargetsInput> = {},
): TargetsInput {
  return {
    containers,
    window: {folderOpen: false, connection: undefined},
    folderHistory: {},
    withConfiguration: new Set(),
    now: FIXED_NOW,
    translate: template => template,
    platform: 'linux',
    ...changes,
  };
}

/** The one row of the tree of one container. */
function rowOf(
  single: ListedContainer,
  changes: Partial<TargetsInput> = {},
): TargetRow {
  const entry = targetsTreeOf(inputOf([single], changes)).groups[0]?.rows[0];
  if (entry === undefined) {
    throw new Error('no entry');
  }
  return entry;
}

/** The labels of the rows of every group, in order. */
function labelsOf(containers: ListedContainer[]): string[][] {
  return targetsTreeOf(inputOf(containers)).groups.map(group =>
    group.rows.map(entry => entry.label),
  );
}

/** The welcome key of the tree of `containers` in a window with no folder. */
function welcomeOf(
  containers: TargetsInput['containers'],
): WelcomeKey | undefined {
  return targetsTreeOf(inputOf(containers)).welcome;
}

/** The first group of the tree of `containers`. */
function firstGroupOf(containers: ListedContainer[]): TargetGroup | undefined {
  return targetsTreeOf(inputOf(containers)).groups[0];
}

/** The icons of the rows of `containers`, one container each. */
function iconsOf(containers: ListedContainer[]): RowIcon[] {
  return containers.map(single => rowOf(single).icon);
}

/** What a tooltip says after its label and name. */
function statusOf(
  container: ListedContainer,
  changes: Partial<TargetsInput> = {},
): string {
  return rowOf(container, changes).tooltip.split(') ')[1] ?? '';
}

/** The icon, the tooltip without its label and name, and the `viewItem` of each container's row. */
function summariesOf(containers: ListedContainer[]): string[][] {
  return containers.map(single => {
    const entry = rowOf(single);
    return [
      entry.icon,
      entry.tooltip.replace(/^\S+ \(\S+\) /, ''),
      entry.viewItem,
    ];
  });
}

const CONNECTION = {
  containerId: 'own',
  hostPath: '/home/u/proj',
  remoteWorkspaceFolder: '/workspaces/proj',
};

describe('the targets model (card containers-29)', () => {
  it('F-0901 AC-1, AC-2, AC-16: the three welcome keys, and an unreachable engine gives no groups', () => {
    deepStrictEqual(
      [
        targetsTreeOf(inputOf('unreachable', {containers: 'unreachable'})),
        targetsTreeOf(inputOf([])),
        targetsTreeOf(
          inputOf([], {window: {folderOpen: true, connection: undefined}}),
        ),
        welcomeOf([container()]),
      ],
      [
        {welcome: 'needsDockerStartOrInstall', groups: []},
        {welcome: 'noContainersWithoutFolder', groups: []},
        {welcome: 'noContainersWithFolder', groups: []},
        undefined,
      ],
    );
  });

  it('F-0901 AC-4: the own dev container is one merged row: label, description, vmActive, Connected, and its tokens', () => {
    const own = container({
      id: 'own',
      name: 'happy_dev',
      labels: DEV_LABELS,
    });
    const tree = targetsTreeOf(
      inputOf([own], {
        window: {folderOpen: true, connection: CONNECTION},
        withConfiguration: new Set(['own']),
      }),
    );
    deepStrictEqual(tree, {
      welcome: undefined,
      groups: [
        {
          id: 'devContainers',
          label: 'Dev Containers',
          rows: [
            {
              id: 'own',
              label: 'proj',
              description: 'happy_dev',
              tooltip: 'proj (happy_dev) Connected',
              icon: 'vmActive',
              viewItem:
                'container dev running own activeFolder configuration details inspect log',
              children: [],
            },
          ],
        },
      ],
    });
  });

  it('F-0901 AC-4: the own row of a window with no folder open has no activeFolder token', () => {
    const own = container({id: 'own', labels: DEV_LABELS});
    deepStrictEqual(
      rowOf(own, {window: {folderOpen: false, connection: CONNECTION}})
        .viewItem,
      'container dev running own details inspect log',
    );
  });

  it('F-0901 AC-6: the same container from an unconnected window is vmRunning, Running, with no own token', () => {
    const single = container({
      id: 'own',
      name: 'happy_dev',
      labels: DEV_LABELS,
    });
    const entry = rowOf(single, {withConfiguration: new Set(['own'])});
    deepStrictEqual(
      [entry.icon, entry.tooltip, entry.viewItem],
      [
        'vmRunning',
        'proj (happy_dev) Running',
        'container dev running configuration openFolder stop remove details inspect log',
      ],
    );
  });

  /** The labels of a container cloned from `source` into the volume `volume`. */
  function cloneLabels(
    source: string | undefined,
    volume: string | undefined,
  ): Record<string, string> {
    return {
      ...DEV_LABELS,
      ...(source === undefined ? {} : {'vsch.local.repository': source}),
      ...(volume === undefined ? {} : {'vsch.local.repository.volume': volume}),
    };
  }

  it('F-0901 AC-27, 6.11: a GitHub-cloned connected row has the four lines exactly, the repository line a link to the repository (c3659-volume-tooltip-link)', () => {
    const own = container({
      id: 'own',
      name: 'happy_dev',
      labels: cloneLabels(
        'https://github.com/microsoft/vscode-remote-try-node',
        'vol-node',
      ),
    });
    deepStrictEqual(
      rowOf(own, {window: {folderOpen: true, connection: CONNECTION}})
        .tooltipLines,
      [
        {icon: 'vm', text: 'proj (happy_dev)'},
        {
          icon: 'github',
          text: 'microsoft/vscode-remote-try-node',
          link: 'https://github.com/microsoft/vscode-remote-try-node',
        },
        {icon: 'file-symlink-directory', text: 'vol-node'},
        {icon: 'vm', text: 'Connected'},
      ],
    );
  });

  it('F-0901 AC-27, 6.11: a source that is not a GitHub address gives unknown-owner and its name, with no link and never the raw address', () => {
    const lines = rowOf(
      container({
        name: 'happy_dev',
        labels: cloneLabels('git://host/path/hello.git', 'vol-hello'),
      }),
    ).tooltipLines;
    deepStrictEqual(lines?.[1], {
      icon: 'source-control',
      text: 'unknown-owner/hello',
    });
  });

  it('F-0901 AC-27, 6.11: the last line is the row’s own status: Running from a window not connected to it, and Exited 0 seconds ago when it exited just now', () => {
    const labels = cloneLabels('https://github.com/a/b', 'vol-b');
    deepStrictEqual(
      [
        container({labels}),
        container({labels, state: 'exited', finishedAt: FIXED_NOW}),
      ].map(single => rowOf(single).tooltipLines?.[3]?.text),
      ['Running', 'Exited 0 seconds ago'],
    );
  });

  it('F-0901 AC-27, 6.11: a bind-mount dev container, and a container with only one of the two labels, have no lines', () => {
    deepStrictEqual(
      [
        container({labels: DEV_LABELS}),
        container({labels: cloneLabels('https://github.com/a/b', undefined)}),
        container({labels: cloneLabels(undefined, 'vol-b')}),
      ].map(single => rowOf(single).tooltipLines),
      [undefined, undefined, undefined],
    );
  });

  it('F-0901 AC-7, AC-21: the headers come in order, each only while it has rows, and Other Containers rows are labelled by image', () => {
    const devContainer = container({labels: DEV_LABELS});
    const plain = container({image: 'nginx:1'});
    deepStrictEqual(
      [
        targetsTreeOf(inputOf([plain, devContainer])).groups.map(group => [
          group.id,
          group.label,
          group.rows.map(entry => entry.label),
        ]),
        targetsTreeOf(inputOf([plain])).groups.map(group => group.id),
        targetsTreeOf(inputOf([devContainer])).groups.map(group => group.id),
      ],
      [
        [
          ['devContainers', 'Dev Containers', ['proj']],
          ['otherContainers', 'Other Containers', ['nginx:1']],
        ],
        ['otherContainers'],
        ['devContainers'],
      ],
    );
  });

  it('F-0901 AC-7: the headers’ texts go through translate', () => {
    const tree = targetsTreeOf(
      inputOf([container({labels: DEV_LABELS}), container()], {
        translate: template => `«${template}»`,
      }),
    );
    deepStrictEqual(
      tree.groups.map(group => group.label),
      ['«Dev Containers»', '«Other Containers»'],
    );
  });

  it('F-0901 AC-8, AC-9, AC-10: Created, Paused and Restarting, with their icons, tooltips and tokens', () => {
    deepStrictEqual(
      summariesOf([
        container({state: 'created', startedAt: undefined}),
        container({state: 'paused'}),
        container({
          state: 'restarting',
          startedAt: FIXED_NOW - 20 * MINUTE,
          finishedAt: FIXED_NOW - 8 * SECOND,
        }),
      ]),
      [
        [
          'vm',
          'Created',
          'container other created attach start details inspect log',
        ],
        [
          'vmOutline',
          'Paused',
          'container other paused attach stop remove details inspect log',
        ],
        [
          'vmOutline',
          'Restarting 8 seconds',
          'container other restarting attach start details inspect log',
        ],
      ],
    );
  });

  it('F-0901 AC-8: Exited uses the vm icon, and the two kinds of exit', () => {
    deepStrictEqual(
      summariesOf([
        container({
          state: 'exited',
          finishedAt: FIXED_NOW - 5 * HOUR - 21 * MINUTE,
        }),
        container({state: 'exited', finishedAt: undefined}),
      ]),
      [
        [
          'vm',
          'Exited 5 hours ago',
          'container other exited attach start remove details inspect log',
        ],
        [
          'vm',
          'Exited',
          'container other exited attach start remove details inspect log',
        ],
      ],
    );
  });

  it('F-0901 AC-11, AC-35, AC-36, AC-54: Exited tooltips at the table’s elapsed times', () => {
    const elapsed = [
      0,
      MINUTE,
      28 * SECOND,
      33 * SECOND,
      95 * SECOND,
      30 * MINUTE + 15 * SECOND,
      66 * MINUTE,
      12 * HOUR + 18 * MINUTE,
      4 * ONE_DAY + 17 * HOUR + 39 * MINUTE,
      26 * HOUR,
    ];
    deepStrictEqual(
      elapsed.map(
        time =>
          rowOf(
            container({state: 'exited', finishedAt: FIXED_NOW - time}),
          ).tooltip.split(') ')[1],
      ),
      [
        'Exited 0 seconds ago',
        'Exited 1 minute ago',
        'Exited 28 seconds ago',
        'Exited 1 minute ago',
        'Exited 2 minutes ago',
        'Exited 1 hour ago',
        'Exited 1 hour ago',
        'Exited 1 day ago',
        'Exited 5 days ago',
        'Exited 1 day ago',
      ],
    );
  });

  it('F-0901 AC-35, AC-39 (6.18): a container that exited before and runs again reads Running with no ago, counted from its start', () => {
    function restarted(since: number): string {
      return statusOf(
        container({
          startedAt: FIXED_NOW - since,
          finishedAt: FIXED_NOW - since - HOUR,
        }),
      );
    }
    deepStrictEqual(
      [restarted(0), restarted(45 * SECOND), restarted(7 * HOUR + 49 * MINUTE)],
      ['Running 0 seconds', 'Running 1 minute', 'Running 8 hours'],
    );
  });

  it('F-0901 AC-35, AC-39: a container that never exited is bare Running until it has run a day, and Running 1 day at 29 hours', () => {
    function running(since: number): string {
      return statusOf(container({startedAt: FIXED_NOW - since}));
    }
    deepStrictEqual(
      [
        running(2 * MINUTE),
        running(70 * MINUTE),
        running(7 * HOUR + 11 * MINUTE),
        running(7 * HOUR + 25 * MINUTE),
        running(29 * HOUR),
        running(2 * ONE_DAY),
      ],
      [
        'Running',
        'Running',
        'Running',
        'Running',
        'Running 1 day',
        'Running 2 days',
      ],
    );
  });

  it('F-0901 AC-39: a paused container that exited before reads Paused with ago from its latest start; one that never did is bare', () => {
    deepStrictEqual(
      [
        rowOf(
          container({
            state: 'paused',
            startedAt: FIXED_NOW - 83 * SECOND,
            finishedAt: FIXED_NOW - HOUR,
          }),
        ).tooltip.split(') ')[1],
        statusOf(container({state: 'paused'})),
      ],
      ['Paused 1 minute ago', 'Paused'],
    );
  });

  it('F-0901 AC-22: at short elapsed times no state says "created at" or counts in years', () => {
    const states: Array<ListedContainer['state']> = [
      'running',
      'created',
      'paused',
      'restarting',
      'exited',
    ];
    const elapsed = [0, 40 * SECOND, 5 * MINUTE, 3 * HOUR, 40 * ONE_DAY];
    const tooltips = states.flatMap(state =>
      elapsed.map(time =>
        rowOf(
          container({
            state,
            startedAt: FIXED_NOW - time,
            finishedAt: FIXED_NOW - time,
          }),
        ).tooltip.toLowerCase(),
      ),
    );
    deepStrictEqual(
      tooltips.filter(
        text => text.includes('created at') || text.includes('year'),
      ),
      [],
    );
  });

  it('F-0901 BR-5: a state with no time to count from has no clause', () => {
    deepStrictEqual(
      [
        container({state: 'running', startedAt: undefined}),
        container({
          state: 'running',
          startedAt: undefined,
          finishedAt: FIXED_NOW - HOUR,
        }),
        container({
          state: 'paused',
          startedAt: undefined,
          finishedAt: FIXED_NOW,
        }),
        container({state: 'restarting', startedAt: undefined}),
      ].map(single => rowOf(single).tooltip.split(') ')[1]),
      ['Running', 'Running', 'Paused', 'Restarting'],
    );
  });

  it('F-0901 AC-10, BR-5: Restarting counts from its start when it has no exit, 0 seconds at once and 1 minute at 59 seconds, with no ago', () => {
    deepStrictEqual(
      [0, 59].map(
        seconds =>
          rowOf(
            container({
              state: 'restarting',
              startedAt: FIXED_NOW - seconds * SECOND,
            }),
          ).tooltip.split(') ')[1],
      ),
      ['Restarting 0 seconds', 'Restarting 1 minute'],
    );
  });

  it('F-0901 BR-5: the words of the clause go through translate', () => {
    const entry = rowOf(
      container({state: 'exited', finishedAt: FIXED_NOW - 2 * HOUR}),
      {
        translate: template =>
          ({'{0} ago': 'il y a {0}', '{0} hours': '{0} heures'})[template] ??
          template,
      },
    );
    deepStrictEqual(entry.tooltip.split(') ')[1], 'Exited il y a 2 heures');
  });

  it('F-0901 AC-24, AC-55: image references are labels as they were written', () => {
    const references = [
      `repo@sha256:${'a'.repeat(64)}`,
      `sha256:${'b'.repeat(64)}`,
      'c0ffee123456',
      'x:1',
      'alpine:latest',
    ];
    deepStrictEqual(
      references.map(image => {
        const entry = rowOf(container({image}));
        return [entry.label, entry.tooltip.startsWith(`${image} (`)];
      }),
      references.map(image => [image, true]),
    );
  });

  it('F-0901 AC-25: identical labels are broken by creation time, most recent first', () => {
    deepStrictEqual(
      firstGroupOf([
        container({
          id: 'old',
          image: 'same',
          createdAt: FIXED_NOW - 3 * ONE_DAY,
        }),
        container({id: 'new', image: 'same', createdAt: FIXED_NOW - ONE_DAY}),
        container({
          id: 'mid',
          image: 'same',
          createdAt: FIXED_NOW - 2 * ONE_DAY,
        }),
      ])?.rows.map(entry => entry.id),
      ['new', 'mid', 'old'],
    );
  });

  it('F-0901 AC-25: with the same time as well, the id keeps the order the same on every call', () => {
    function orderOf(order: string[]): string[] | undefined {
      return targetsTreeOf(
        inputOf(
          order.map(identity =>
            container({id: identity, image: 'same', createdAt: 1}),
          ),
        ),
      ).groups[0]?.rows.map(entry => entry.id);
    }
    deepStrictEqual(
      [orderOf(['b', 'a', 'c']), orderOf(['c', 'b', 'a'])],
      [
        ['a', 'b', 'c'],
        ['a', 'b', 'c'],
      ],
    );
  });

  it('F-0901 AC-25: in Dev Containers too, identical labels are broken by creation time, most recent first', () => {
    const tree = targetsTreeOf(
      inputOf([
        container({
          id: 'old',
          labels: DEV_LABELS,
          createdAt: FIXED_NOW - 3 * ONE_DAY,
        }),
        container({
          id: 'new',
          labels: DEV_LABELS,
          createdAt: FIXED_NOW - ONE_DAY,
        }),
        container({
          id: 'mid',
          labels: DEV_LABELS,
          createdAt: FIXED_NOW - 2 * ONE_DAY,
        }),
        container({id: 'plain'}),
      ]),
    );
    deepStrictEqual(
      tree.groups
        .find(group => group.id === 'devContainers')
        ?.rows.map(entry => [entry.id, entry.label]),
      [
        ['new', 'proj'],
        ['mid', 'proj'],
        ['old', 'proj'],
      ],
    );
  });

  it('F-0901 AC-48: the order of labels is the collation of an English display language', () => {
    const names = [
      'Zulu',
      'apple',
      'Banana',
      'folder10',
      'folder9',
      '_under',
      'éclair',
      'eclair',
      'fig',
      'APPLE',
      'a-b',
      'ab',
      'Ápple',
    ];
    deepStrictEqual(
      labelsOf(
        names.map(name =>
          container({labels: {'devcontainer.local_folder': `/w/${name}`}}),
        ),
      ),
      [
        [
          '_under',
          'a-b',
          'ab',
          'apple',
          'APPLE',
          'Ápple',
          'Banana',
          'eclair',
          'éclair',
          'fig',
          'folder10',
          'folder9',
          'Zulu',
        ],
      ],
    );
  });

  it('F-0901 AC-30, AC-31, AC-32, AC-42, AC-43: label families decide the group, and the configuration token comes from the input', () => {
    const current = container({id: 'c', labels: DEV_LABELS});
    const legacy = container({
      id: 'l',
      labels: {'vsch.local.folder': '/w/old'},
    });
    const repository = container({
      id: 'r',
      labels: {'vsch.local.repository': 'https://example.test/repo.git'},
    });
    const volume = container({
      id: 'v',
      labels: {'vsch.local.volume': 'volume'},
    });
    const tree = targetsTreeOf(
      inputOf([current, legacy, repository, volume], {
        withConfiguration: new Set(['c', 'v']),
      }),
    );
    deepStrictEqual(
      tree.groups.map(group => [
        group.id,
        group.rows.map(entry => [entry.id, entry.viewItem]),
      ]),
      [
        [
          'devContainers',
          [
            ['l', 'container dev running stop remove details inspect log'],
            [
              'c',
              'container dev running configuration openFolder stop remove details inspect log',
            ],
            ['r', 'container dev running stop remove details inspect log'],
          ],
        ],
        [
          'otherContainers',
          [
            [
              'v',
              'container other running attach stop remove details inspect log',
            ],
          ],
        ],
      ],
    );
  });

  it('F-0901 6.20: a container in a state the view has no token for keeps the others', () => {
    deepStrictEqual(
      [
        rowOf(container({state: 'dead'})).viewItem,
        statusOf(container({state: 'removing'})),
        iconsOf([container({state: 'dead'})])[0],
      ],
      ['container other attach details inspect log', 'Removing', 'vm'],
    );
  });

  it('F-0901 AC-49: the folder labels of a Linux UI', () => {
    const values = [
      '/tmp/proj/',
      'c:/Users/u/fwd',
      'c:\\Users\\u\\win',
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\unc',
      '/tmp/a\\b',
      '/',
      '///',
    ];
    deepStrictEqual(
      values.map(value => {
        const entry = rowOf(
          container({labels: {'devcontainer.local_folder': value}}),
        );
        return [entry.label, entry.tooltip.startsWith(`${entry.label} (`)];
      }),
      [
        ['proj', true],
        ['fwd', true],
        ['c:\\Users\\u\\win', true],
        ['\\\\wsl.localhost\\Ubuntu\\home\\u\\unc', true],
        ['a\\b', true],
        ['/', true],
        ['///', true],
      ],
    );
  });

  it('F-0901 AC-50, AC-52: the folder labels of a Windows UI, which separates at both backslash and slash', () => {
    const values = [
      '/home/u/posix',
      '/tmp/trail/',
      'C:\\Users\\u\\wintrail\\',
      'c:\\Users\\u\\winproj',
      'c:/Users/u/fwd',
      '/tmp/back\\slash',
      'c:\\Users\\u\\mix/sub',
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj',
      '\\',
    ];
    deepStrictEqual(
      values.map(value => {
        const entry = rowOf(
          container({labels: {'devcontainer.local_folder': value}}),
          {platform: 'win32'},
        );
        return [entry.label, entry.tooltip.startsWith(`${entry.label} (`)];
      }),
      [
        ['posix', true],
        ['trail', true],
        ['wintrail', true],
        ['winproj', true],
        ['fwd', true],
        ['slash', true],
        ['sub', true],
        ['proj', true],
        ['\\', true],
      ],
    );
  });

  it('F-0901 BR-13: the headers have fixed ids, the rows are their containers’ ids, and two calls agree', () => {
    const containers = [
      container({id: 'first', labels: DEV_LABELS}),
      container({id: 'second'}),
    ];
    const first = targetsTreeOf(inputOf(containers));
    const second = targetsTreeOf(inputOf(containers));
    deepStrictEqual(
      [
        first.groups.map(group => [
          group.id,
          group.rows.map(entry => entry.id),
        ]),
        second,
      ],
      [
        [
          ['devContainers', ['first']],
          ['otherContainers', ['second']],
        ],
        first,
      ],
    );
  });

  it('F-0901 6.20: the own row of an Other Containers container stays in its group, with the active icon', () => {
    const entry = rowOf(container({id: 'own'}), {
      window: {folderOpen: true, connection: CONNECTION},
    });
    deepStrictEqual(
      [entry.icon, entry.tooltip.split(') ')[1], entry.viewItem],
      [
        'vmActive',
        'Connected',
        'container other running own attach details inspect log',
      ],
    );
  });

  /** The action tokens of a row: what follows the state, own, activeFolder and configuration tokens. */
  function actionsOf(
    single: ListedContainer,
    changes: Partial<TargetsInput> = {},
  ): string[] {
    const tokens = rowOf(single, changes).viewItem.split(' ');
    return tokens.filter(token =>
      [
        'openFolder',
        'start',
        'stop',
        'remove',
        'details',
        'inspect',
        'log',
      ].includes(token),
    );
  }

  it('F-0902 3.1, BR-5, BR-19: openFolder is on a configured dev container that is not the window’s own, in any state', () => {
    function configured(state: string): boolean {
      return actionsOf(container({id: 'a', labels: DEV_LABELS, state}), {
        withConfiguration: new Set(['a']),
      }).includes('openFolder');
    }
    deepStrictEqual(
      [
        configured('running'),
        configured('exited'),
        actionsOf(container({id: 'a', labels: DEV_LABELS}), {
          window: {
            folderOpen: true,
            connection: {...CONNECTION, containerId: 'a'},
          },
          withConfiguration: new Set(['a']),
        }).includes('openFolder'),
        actionsOf(container({id: 'a', labels: DEV_LABELS})).includes(
          'openFolder',
        ),
        actionsOf(container({id: 'a'}), {
          withConfiguration: new Set(['a']),
        }).includes('openFolder'),
      ],
      [true, true, false, false, false],
    );
  });

  it('F-0902 3.1: start is on exited, created and restarting rows and no other', () => {
    deepStrictEqual(
      ['exited', 'created', 'restarting', 'running', 'paused', 'dead'].map(
        state => actionsOf(container({state})).includes('start'),
      ),
      [true, true, true, false, false, false],
    );
  });

  it('F-0902 3.1: stop is on running and paused rows and no other', () => {
    deepStrictEqual(
      ['running', 'paused', 'exited', 'created', 'restarting', 'dead'].map(
        state => actionsOf(container({state})).includes('stop'),
      ),
      [true, true, false, false, false, false],
    );
  });

  it('F-0902 3.1, F-0901 AC-41: remove is on running, paused and exited rows and no other', () => {
    deepStrictEqual(
      ['running', 'exited', 'paused', 'created', 'restarting', 'dead'].map(
        state => actionsOf(container({state})).includes('remove'),
      ),
      [true, true, true, false, false, false],
    );
  });

  it('F-0902 BR-5: the window’s own row offers no open, start, stop or remove, and every row offers details, inspect and log', () => {
    deepStrictEqual(
      [
        actionsOf(container({id: 'own', labels: DEV_LABELS}), {
          window: {folderOpen: true, connection: CONNECTION},
          withConfiguration: new Set(['own']),
        }),
        actionsOf(container({state: 'dead'})),
      ],
      [
        ['details', 'inspect', 'log'],
        ['details', 'inspect', 'log'],
      ],
    );
  });
});

describe('a Docker Compose dev container in the view (card containers-146)', () => {
  const COMPOSE_LABELS = {
    ...DEV_LABELS,
    'com.docker.compose.project': 'proj_devcontainer',
  };
  const BINDS = [{source: '/home/u/proj', destination: '/workspaces/proj'}];

  it('F-0901 AC-37: the row is labelled with the folder, keeps one child for the folder it opens, and offers the container actions only', () => {
    const compose = container({
      id: 'cmp',
      name: 'proj_devcontainer-app-1',
      labels: COMPOSE_LABELS,
      binds: BINDS,
    });
    const entry = rowOf(compose, {withConfiguration: new Set(['cmp'])});
    deepStrictEqual(
      [entry.label, entry.description, entry.viewItem, entry.children],
      [
        'proj',
        'proj_devcontainer-app-1',
        'container dev running configuration stop remove details inspect log',
        [
          {
            id: 'cmp/folder',
            containerId: 'cmp',
            label: 'proj',
            description: '/workspaces/proj',
            tooltip: 'proj',
            icon: 'folder',
            viewItem: 'folder openFolder',
            children: [],
          },
        ],
      ],
    );
  });

  it('F-0901 AC-37: from the window that holds it the parent has no folder token, and the child is the active folder with the close action and no open', () => {
    const compose = container({
      id: 'cmp',
      labels: COMPOSE_LABELS,
      binds: BINDS,
    });
    const entry = rowOf(compose, {
      window: {
        folderOpen: true,
        connection: {...CONNECTION, containerId: 'cmp'},
      },
      withConfiguration: new Set(['cmp']),
    });
    deepStrictEqual(
      [
        entry.viewItem,
        entry.children[0]?.viewItem,
        entry.children[0]?.tooltip,
        entry.children[0]?.icon,
      ],
      [
        'container dev running own configuration details inspect log',
        'folder own activeFolder',
        'Active Folder proj',
        'folderActive',
      ],
    );
  });

  it('F-0901 AC-37: a Compose container with no mount of its folder, and a container that is no Compose one, have no child', () => {
    deepStrictEqual(
      [
        rowOf(container({labels: COMPOSE_LABELS})).children,
        rowOf(container({labels: DEV_LABELS, binds: BINDS})).children,
        rowOf(
          container({
            labels: {'com.docker.compose.project': 'p'},
            binds: BINDS,
          }),
        ).children,
      ],
      [[], [], []],
    );
  });

  it('F-0901 AC-37: a child that cannot be opened because its configuration is gone has no open token', () => {
    const compose = container({
      id: 'cmp',
      labels: COMPOSE_LABELS,
      binds: BINDS,
    });
    deepStrictEqual(rowOf(compose).children[0]?.viewItem, 'folder');
  });
});

describe('the attached containers in the view (card containers-165)', () => {
  it('F-0901 AC-33, AC-28, F-0902 AC-9 (c165-group-part): a plain container with a recorded folder moves to Dev Containers with its label, tooltip and one container-shaped row unchanged, and one with none stays in Other Containers', () => {
    const plain = container({name: 'webapp', image: 'node:20'});
    const withNone = targetsTreeOf(inputOf([plain]));
    const withOne = targetsTreeOf(
      inputOf([plain], {
        folderHistory: {webapp: {folders: ['/work/app'], active: undefined}},
      }),
    );
    const before = withNone.groups[0]?.rows[0];
    const after = withOne.groups[0]?.rows[0];
    deepStrictEqual(
      [
        withNone.groups.map(group => group.id),
        withOne.groups.map(group => group.id),
        after?.label,
        after?.tooltip,
        after?.viewItem,
        after?.children,
        after?.viewItem === before?.viewItem,
      ],
      [
        ['otherContainers'],
        ['devContainers'],
        'node:20',
        before?.tooltip,
        before?.viewItem,
        [],
        true,
      ],
    );
  });

  it('F-0901 AC-12, AC-13, F-0902 AC-10, AC-19, AC-20 (c165-children-part): two recorded folders make a parent row with a child for each, the active one first with the active icon and only the open actions, and the recent ones with the actions to open and remove them', () => {
    const plain = container({name: 'webapp', image: 'node:20'});
    const input = inputOf([plain], {
      window: {
        folderOpen: true,
        connection: {
          containerId: plain.id,
          hostPath: '',
          remoteWorkspaceFolder: '/work/b',
        },
      },
      folderHistory: {
        webapp: {folders: ['/work/b', '/work/a'], active: '/work/b'},
      },
    });
    const parent = targetsTreeOf(input).groups[0]?.rows[0];
    deepStrictEqual(
      [
        parent?.viewItem.includes('attach'),
        parent?.children.map(child => [
          child.label,
          child.icon,
          child.tooltip,
          child.viewItem,
        ]),
      ],
      [
        true,
        [
          ['b', 'folderActive', 'Active Folder b', 'folder own activeFolder'],
          ['a', 'folder', 'a', 'folder openFolder removeFolder'],
        ],
      ],
    );
  });
  it('F-0901 AC-12 (c165-other-window-part): a record whose container another window is connected to shows no active folder, and a window that is not connected to any shows none either', () => {
    const plain = container({name: 'webapp', image: 'node:20'});
    const history = {
      webapp: {folders: ['/work/b', '/work/a'], active: '/work/b'},
    };
    function icons(
      connection: TargetsInput['window']['connection'],
    ): string[] | undefined {
      return targetsTreeOf(
        inputOf([plain], {
          window: {folderOpen: true, connection},
          folderHistory: history,
        }),
      ).groups[0]?.rows[0]?.children.map(child => child.icon);
    }
    deepStrictEqual(
      [
        icons({
          containerId: 'another',
          hostPath: '',
          remoteWorkspaceFolder: '/work/b',
        }),
        icons(undefined),
      ],
      [
        ['folder', 'folder'],
        ['folder', 'folder'],
      ],
    );
  });

  it('F-0902 AC-10 (c165-no-state-part): a row whose container has no state names no recorded folder to a command', () => {
    const plain = container({name: 'webapp', image: 'node:20'});
    const [first] =
      targetsTreeOf(
        inputOf([plain], {
          folderHistory: {
            webapp: {folders: ['/work/b', '/work/a'], active: undefined},
          },
        }),
      ).groups[0]?.rows[0]?.children ?? [];
    deepStrictEqual(
      [
        recordedFolderOf(first)?.folder,
        recordedFolderOf({
          ...first,
          container: {image: 'node:20', state: undefined},
        }),
      ],
      ['/work/b', undefined],
    );
  });

  it('F-0902 AC-10 (c165-recorded-part): a folder of the history names its container and folder to a command, and any other argument names none', () => {
    const plain = container({name: 'webapp', image: 'node:20'});
    const parent = targetsTreeOf(
      inputOf([plain], {
        folderHistory: {
          webapp: {folders: ['/work/b', '/work/a'], active: undefined},
        },
      }),
    ).groups[0]?.rows[0];
    const [first] = parent?.children ?? [];
    deepStrictEqual(
      [
        recordedFolderOf(first),
        recordedFolderOf(parent),
        recordedFolderOf(undefined),
        recordedFolderOf('text'),
        recordedFolderOf({...first, viewItem: 'container other'}),
      ],
      [
        {
          folder: '/work/b',
          containerName: 'webapp',
          containerId: plain.id,
          image: 'node:20',
          state: 'running',
          devContainer: false,
        },
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});

describe('the sub-folders of a bind-mount dev container in the view (card #3894)', () => {
  function bound(): ListedContainer {
    return container({
      id: 'bound',
      name: 'quirky_bell',
      labels: DEV_LABELS,
      binds: [{source: '/home/u/proj', destination: '/workspaces/proj'}],
    });
  }
  const history = {
    quirky_bell: {
      folders: ['/workspaces/proj/sub2', '/workspaces/proj/sub'],
      active: undefined,
      original: '/workspaces/proj',
    },
  };
  function childrenOf(
    changes: Partial<TargetsInput>,
  ): Array<[string, string, string, string]> {
    return rowOf(bound(), changes).children.map(child => [
      child.label,
      child.description,
      child.icon,
      child.viewItem,
    ]);
  }

  it('F-0901 AC-59, BR-2 (c3894-merged-part): with no sub-folder recorded the container stays the single merged row with no child', () => {
    deepStrictEqual(childrenOf({}), []);
  });

  it('F-0901 AC-59, BR-2 (c3894-order-part): with sub-folders recorded the container has the original folder first and then the sub-folders most recent first, the original with no Remove Recent Folder', () => {
    deepStrictEqual(childrenOf({folderHistory: history}), [
      ['proj', '/workspaces/proj', 'folder', 'folder devFolder openFolder'],
      [
        'sub2',
        '/workspaces/proj/sub2',
        'folder',
        'folder devFolder openFolder removeFolder',
      ],
      [
        'sub',
        '/workspaces/proj/sub',
        'folder',
        'folder devFolder openFolder removeFolder',
      ],
    ]);
  });

  it('F-0901 AC-59 (c3894-active-part): in the window on a sub-folder that row is the active one with the active icon and no open or remove token, and in the window on the original folder the original is', () => {
    const connection = {
      containerId: 'bound',
      hostPath: '/home/u/proj',
      remoteWorkspaceFolder: '/workspaces/proj',
    };
    deepStrictEqual(
      [
        childrenOf({
          folderHistory: {
            quirky_bell: {
              ...history.quirky_bell,
              active: '/workspaces/proj/sub',
            },
          },
          window: {folderOpen: true, connection},
        }).map(child => [child[0], child[2], child[3]]),
        childrenOf({
          folderHistory: history,
          window: {folderOpen: true, connection},
        }).map(child => [child[0], child[2], child[3]]),
      ],
      [
        [
          ['proj', 'folder', 'folder devFolder openFolder'],
          ['sub', 'folderActive', 'folder devFolder activeFolder'],
          ['sub2', 'folder', 'folder devFolder openFolder removeFolder'],
        ],
        [
          ['proj', 'folderActive', 'folder devFolder activeFolder'],
          ['sub2', 'folder', 'folder devFolder openFolder removeFolder'],
          ['sub', 'folder', 'folder devFolder openFolder removeFolder'],
        ],
      ],
    );
  });

  it('F-0901 AC-59 (c3894-parent-open-part): the container row that has folder rows offers no Open in Container, its folder rows do, and with none recorded it keeps it', () => {
    deepStrictEqual(
      [
        rowOf(bound(), {
          folderHistory: history,
          withConfiguration: new Set(['bound']),
        }).viewItem.includes('openFolder'),
        rowOf(bound(), {
          withConfiguration: new Set(['bound']),
        }).viewItem.includes('openFolder'),
      ],
      [false, true],
    );
  });

  it('F-0901 AC-59 (c3894-parent-menu-part): the row of a connected container that has folder rows has no Close Workspace token of its own, which its active folder row holds, and with none recorded it keeps it', () => {
    const connection = {
      containerId: 'bound',
      hostPath: '/home/u/proj',
      remoteWorkspaceFolder: '/workspaces/proj',
    };
    deepStrictEqual(
      [
        rowOf(bound(), {
          folderHistory: history,
          window: {folderOpen: true, connection},
        }).viewItem.includes('activeFolder'),
        rowOf(bound(), {
          window: {folderOpen: true, connection},
        }).viewItem.includes('activeFolder'),
      ],
      [false, true],
    );
  });

  it('F-0901 AC-59 (c3894-one-original-part): the original folder is the one the record keeps, the connect’s own, even when the mount is above it, and no row repeats another’s id', () => {
    const above = container({
      id: 'above',
      name: 'quirky_bell',
      labels: DEV_LABELS,
      binds: [{source: '/home/u/proj', destination: '/workspaces/proj'}],
    });
    const children = rowOf(above, {
      folderHistory: {
        quirky_bell: {
          folders: ['/workspaces/proj/sub'],
          active: undefined,
          original: '/workspaces/proj/src',
        },
      },
    }).children;
    deepStrictEqual(
      [
        children.map(child => child.description),
        new Set(children.map(child => child.id)).size,
      ],
      [['/workspaces/proj/src', '/workspaces/proj/sub'], 2],
    );
  });

  it('F-0901 AC-59 (c3894-merge-back-part): once the last sub-folder is removed the container is the single merged row again', () => {
    deepStrictEqual(
      childrenOf({
        folderHistory: withFolderRemoved(
          withFolderRemoved(
            historyOf(history),
            'quirky_bell',
            '/workspaces/proj/sub2',
          ),
          'quirky_bell',
          '/workspaces/proj/sub',
        ),
      }),
      [],
    );
  });

  it('F-0901 AC-59 (c3894-argument-part): the row of a sub-folder, as a command is given it, names its dev container, and the row of an attached container’s folder does not', () => {
    const [, nested] = rowOf(bound(), {
      folderHistory: history,
    }).children;
    deepStrictEqual(
      [
        recordedFolderOf(nested)?.devContainer,
        recordedFolderOf(nested)?.folder,
        recordedFolderOf({
          ...nested,
          viewItem: 'folder openFolder removeFolder',
        })?.devContainer,
      ],
      [true, '/workspaces/proj/sub2', false],
    );
  });
});
