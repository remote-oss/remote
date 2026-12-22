import {deepStrictEqual} from 'node:assert';
import {
  type ContainerFacts,
  composeDiscoveryArguments,
  createdKey,
  decide,
  decideByLabels,
  decideCompose,
  devContainerFolderOf,
  discoveryArguments,
  idLabels,
  isDevContainer,
  labelsDiscoveryArguments,
  legacyDiscoveryArguments,
  legacyIdLabels,
  configFileOf,
  localFolderOf,
  formerVolumeIdLabels,
  volumeIdLabels,
} from '../../src/lifecycle/labels.ts';

const FOLDER = '/w/a b';
const CONFIG = '/w/a b/.devcontainer/devcontainer.json';
const LEGACY_FOLDER = '/w/p';

/** A container labelled for `folder` and `config` (none when null), created at `created`. */
function container(
  containerId: string,
  status: string,
  created: string,
  config: string | null = CONFIG,
  folder = FOLDER,
): ContainerFacts {
  return {
    id: containerId,
    created,
    status,
    labels: {
      'devcontainer.local_folder': folder,
      ...(config === null ? {} : {'devcontainer.config_file': config}),
    },
  };
}

/** A legacy-labelled container for `folder`, created at `created`, with the given quality. */
function legacy(
  containerId: string,
  status: string,
  created: string,
  quality = 'stable',
  folder = LEGACY_FOLDER,
): ContainerFacts {
  return {
    id: containerId,
    created,
    status,
    labels: {'vsch.local.folder': folder, 'vsch.quality': quality},
  };
}

const EARLIER = '2026-10-14T03:00:28.107239685Z';
const LATER = '2026-10-14T03:05:00Z';
const STANDARD = idLabels(FOLDER, CONFIG);

describe('how a folder is labelled and its container chosen', () => {
  it('C7: the id labels are the folder and the configuration file, in that order', () => {
    deepStrictEqual(idLabels(FOLDER, CONFIG), [
      'devcontainer.local_folder=/w/a b',
      'devcontainer.config_file=/w/a b/.devcontainer/devcontainer.json',
    ]);
  });

  it('contracts 6: the discovery query holds a folder with spaces, quotes and a comma as one unchanged element', () => {
    deepStrictEqual(discoveryArguments('/w/x,"y" z'), [
      'ps',
      '-a',
      '-q',
      '--no-trunc',
      '--filter',
      'label=devcontainer.local_folder=/w/x,"y" z',
    ]);
  });

  it('F-0409: the legacy query\u2019s arguments', () => {
    deepStrictEqual(legacyDiscoveryArguments('/w/a b'), [
      'ps',
      '-a',
      '-q',
      '--no-trunc',
      '--filter',
      'label=vsch.local.folder=/w/a b',
      '--filter',
      'label=vsch.quality=stable',
    ]);
  });

  it("F-0409 AC-3 (C7's half): no container gives create", () => {
    deepStrictEqual(decide(FOLDER, CONFIG, []), {kind: 'create'});
  });

  for (const status of ['running', 'exited', 'created'] as const) {
    it(`F-0409 BR-3: a ${status} container of the exact pair is used`, () => {
      deepStrictEqual(
        decide(FOLDER, CONFIG, [container('c1', status, EARLIER)]),
        {kind: 'use', containerId: 'c1', status, idLabels: STANDARD},
      );
    });
  }

  for (const status of ['paused', 'restarting', 'dead', 'frozen']) {
    it(`F-0409 BR-3: a ${status} container is unusable`, () => {
      deepStrictEqual(
        decide(FOLDER, CONFIG, [container('c1', status, EARLIER)]),
        {kind: 'unusable', containerId: 'c1', status},
      );
    });
  }

  it('F-0409 AC-15: a container of another configuration file is never a candidate', () => {
    const other = container('c1', 'running', EARLIER, '/w/a b/other.json');
    deepStrictEqual(
      [
        decide(FOLDER, CONFIG, [other]),
        decide(FOLDER, '/w/a b/other.json', [other]),
      ],
      [
        {kind: 'create'},
        {
          kind: 'use',
          containerId: 'c1',
          status: 'running',
          idLabels: idLabels(FOLDER, '/w/a b/other.json'),
        },
      ],
    );
  });

  it('F-0409 AC-1, BR-2: a container with the folder label only is used, found by that label alone, so that the CLI finds it and makes no second one', () => {
    deepStrictEqual(
      decide(FOLDER, CONFIG, [container('c1', 'exited', EARLIER, null)]),
      {
        kind: 'use',
        containerId: 'c1',
        status: 'exited',
        idLabels: [`devcontainer.local_folder=${FOLDER}`],
      },
    );
  });

  it('F-0409 AC-1, BR-2: with a container of another configuration of the folder about, the folder-only container is used with the pair, since the folder label alone would find either', () => {
    deepStrictEqual(
      decide(FOLDER, CONFIG, [
        container('folder-only', 'exited', EARLIER, null),
        container('other', 'running', LATER, '/w/a b/other.json'),
      ]),
      {
        kind: 'use',
        containerId: 'folder-only',
        status: 'exited',
        idLabels: STANDARD,
      },
    );
  });

  it('F-0409 AC-1, BR-2: a container of another configuration that is being removed does not keep the pair', () => {
    deepStrictEqual(
      decide(FOLDER, CONFIG, [
        container('folder-only', 'exited', EARLIER, null),
        container('other', 'removing', LATER, '/w/a b/other.json'),
      ]),
      {
        kind: 'use',
        containerId: 'folder-only',
        status: 'exited',
        idLabels: [`devcontainer.local_folder=${FOLDER}`],
      },
    );
  });

  it('F-0409 BR-2: an exact pair older than a folder-only container still wins, since tiers come before age', () => {
    deepStrictEqual(
      decide(FOLDER, CONFIG, [
        container('old-exact', 'exited', EARLIER),
        container('new-folder', 'running', LATER, null),
      ]),
      {
        kind: 'use',
        containerId: 'old-exact',
        status: 'exited',
        idLabels: STANDARD,
      },
    );
  });

  it('F-0409 BR-3: of two exact pairs the newer wins, whatever its status', () => {
    deepStrictEqual(
      decide(FOLDER, CONFIG, [
        container('old', 'running', EARLIER),
        container('new', 'exited', LATER),
      ]),
      {kind: 'use', containerId: 'new', status: 'exited', idLabels: STANDARD},
    );
  });

  it('F-0409 AC-25: a container being removed is not a candidate', () => {
    deepStrictEqual(
      [
        decide(FOLDER, CONFIG, [container('c1', 'removing', LATER)]),
        decide(FOLDER, CONFIG, [
          container('c1', 'removing', LATER),
          container('c2', 'exited', EARLIER),
        ]),
      ],
      [
        {kind: 'create'},
        {kind: 'use', containerId: 'c2', status: 'exited', idLabels: STANDARD},
      ],
    );
  });

  it('F-0409 AC-28: a folder reached through a link is another string, so it gets a new container', () => {
    deepStrictEqual(
      decide('/link/w', CONFIG, [
        container('c1', 'running', EARLIER, CONFIG, '/real/w'),
      ]),
      {kind: 'create'},
    );
  });

  it('F-0409 AC-1: a legacy container is used', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [legacy('lc1', 'exited', EARLIER)]),
      {
        kind: 'use',
        containerId: 'lc1',
        status: 'exited',
        idLabels: legacyIdLabels(LEGACY_FOLDER),
      },
    );
  });

  it('F-0409 AC-37: a legacy container beats an older and a newer exact pair', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        container(
          'exact-01',
          'exited',
          '2026-01-01T00:00:00Z',
          CONFIG,
          LEGACY_FOLDER,
        ),
        legacy('legacy-02', 'exited', '2026-01-02T00:00:00Z'),
        container(
          'exact-03',
          'exited',
          '2026-01-03T00:00:00Z',
          CONFIG,
          LEGACY_FOLDER,
        ),
      ]),
      {
        kind: 'use',
        containerId: 'legacy-02',
        status: 'exited',
        idLabels: legacyIdLabels(LEGACY_FOLDER),
      },
    );
  });

  it('F-0409 AC-37: a legacy container beats a newer folder-only one', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        legacy('legacy-01', 'exited', '2026-01-01T00:00:00Z'),
        container(
          'folder-02',
          'running',
          '2026-01-02T00:00:00Z',
          null,
          LEGACY_FOLDER,
        ),
      ]),
      {
        kind: 'use',
        containerId: 'legacy-01',
        status: 'exited',
        idLabels: legacyIdLabels(LEGACY_FOLDER),
      },
    );
  });

  it('F-0409 BR-3: the newest of two legacy containers', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        legacy('legacy-01', 'exited', '2026-01-01T00:00:00Z'),
        legacy('legacy-02', 'exited', '2026-01-02T00:00:00Z'),
      ]),
      {
        kind: 'use',
        containerId: 'legacy-02',
        status: 'exited',
        idLabels: legacyIdLabels(LEGACY_FOLDER),
      },
    );
  });

  it("F-0409: a legacy container with another quality isn't a candidate", () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        legacy('lc1', 'exited', EARLIER, 'insider'),
      ]),
      {kind: 'create'},
    );
  });

  it("F-0409: a legacy container of another folder isn't a candidate", () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        legacy('lc1', 'exited', EARLIER, 'stable', '/w/q'),
      ]),
      {kind: 'create'},
    );
  });

  it('F-0409 BR-3: a removing legacy container is skipped', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [
        legacy('legacy-01', 'removing', LATER),
        container('exact-02', 'exited', EARLIER, CONFIG, LEGACY_FOLDER),
      ]),
      {
        kind: 'use',
        containerId: 'exact-02',
        status: 'exited',
        idLabels: idLabels(LEGACY_FOLDER, CONFIG),
      },
    );
  });

  it('F-0409 BR-3: a paused legacy container is unusable', () => {
    deepStrictEqual(
      decide(LEGACY_FOLDER, CONFIG, [legacy('lc1', 'paused', EARLIER)]),
      {kind: 'unusable', containerId: 'lc1', status: 'paused'},
    );
  });

  it('C7: a fraction the engine trimmed sorts as time', () => {
    deepStrictEqual(
      [
        createdKey('2026-10-14T03:00:28.1Z') >
          createdKey('2026-10-14T03:00:28.09Z'),
        createdKey('2026-10-14T03:00:28Z') <
          createdKey('2026-10-14T03:00:28.000000001Z'),
      ],
      [true, true],
    );
  });

  it('C7: a time of another form is its own key', () => {
    deepStrictEqual(createdKey('yesterday'), 'yesterday');
  });

  it('C7: two equal creation times give the greater id, in either order', () => {
    const left = container('aa', 'exited', EARLIER);
    const right = container('bb', 'exited', EARLIER);
    deepStrictEqual(
      [
        decide(FOLDER, CONFIG, [left, right]),
        decide(FOLDER, CONFIG, [right, left]),
      ],
      [
        {kind: 'use', containerId: 'bb', status: 'exited', idLabels: STANDARD},
        {kind: 'use', containerId: 'bb', status: 'exited', idLabels: STANDARD},
      ],
    );
  });

  it('F-0901 AC-30, AC-31 (6.14): the folder labels make a dev container, the repository one included, and the volume labels do not', () => {
    const cases: Array<Record<string, string>> = [
      {'devcontainer.local_folder': '/w/a'},
      {'vsch.local.folder': '/w/b'},
      {'vsch.local.repository': 'https://example.test/r.git'},
      {'vsc.devcontainer.volume.name': 'volume'},
      {'vsch.local.volume': 'volume'},
      {},
    ];
    deepStrictEqual(
      cases.map(labels => [
        devContainerFolderOf(labels),
        isDevContainer(labels),
      ]),
      [
        ['/w/a', true],
        ['/w/b', true],
        ['https://example.test/r.git', true],
        [undefined, false],
        [undefined, false],
        [undefined, false],
      ],
    );
  });

  it('F-0901 BR-1: the current folder label wins over the legacy ones', () => {
    deepStrictEqual(
      devContainerFolderOf({
        'vsch.local.repository': 'https://example.test/r.git',
        'vsch.local.folder': '/w/old',
        'devcontainer.local_folder': '/w/new',
      }),
      '/w/new',
    );
  });

  it('F-0901 BR-11, card containers-30: the local folder is the current label or the legacy folder, never a repository, and the configuration file is the label that names one', () => {
    deepStrictEqual(
      [
        localFolderOf({'devcontainer.local_folder': '/w/new'}),
        localFolderOf({'vsch.local.folder': '/w/old'}),
        localFolderOf({'vsch.local.repository': 'https://example.test/r.git'}),
        configFileOf({'devcontainer.config_file': '/w/c.json'}),
        configFileOf({'devcontainer.local_folder': '/w/new'}),
      ],
      ['/w/new', '/w/old', undefined, '/w/c.json', undefined],
    );
  });
});

describe('the lookup of a Compose project’s container (F-0413 6.6, 6.9)', () => {
  it('F-0413 AC-10: the engine query lists the containers of one service of the project by the Compose labels', () => {
    deepStrictEqual(composeDiscoveryArguments('proj', 'app'), [
      'ps',
      '-a',
      '-q',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=proj',
      '--filter',
      'label=com.docker.compose.service=app',
    ]);
  });

  it('F-0413 AC-44: the newest container of the service wins whatever its folder labels, and a running, exited or created one is used with the folder’s id labels', () => {
    const decisions = ['running', 'exited', 'created'].map(status =>
      decideCompose(FOLDER, CONFIG, [
        container('old', 'running', '2026-10-14T03:00:00Z'),
        {
          id: 'new',
          created: '2026-10-14T04:00:00Z',
          status,
          labels: {'com.docker.compose.service': 'app'},
        },
      ]),
    );
    deepStrictEqual(
      decisions,
      ['running', 'exited', 'created'].map(status => ({
        kind: 'use',
        containerId: 'new',
        status,
        idLabels: idLabels(FOLDER, CONFIG),
      })),
    );
  });

  it('F-0413 AC-46: no container, or only one that is being removed, is a create', () => {
    deepStrictEqual(
      [
        decideCompose(FOLDER, CONFIG, []),
        decideCompose(FOLDER, CONFIG, [
          container('gone', 'removing', '2026-10-14T03:00:00Z'),
        ]),
      ],
      [{kind: 'create'}, {kind: 'create'}],
    );
  });

  it('F-0409 AC-27: a paused container is unusable', () => {
    deepStrictEqual(
      decideCompose(FOLDER, CONFIG, [
        container('p', 'paused', '2026-10-14T03:00:00Z'),
      ]),
      {kind: 'unusable', containerId: 'p', status: 'paused'},
    );
  });
});

describe('the labels of a clone in a volume (card containers-151)', () => {
  const IDENTITY = {
    repositoryPath: 'https://github.com/o/r/tree/a=b',
    volumeName: 'r-1',
    folder: 'r',
    configFile: '/workspaces/r/.devcontainer.json',
  };
  const LABELS = volumeIdLabels(
    IDENTITY,
    'file:///workspaces/r/.devcontainer.json',
  );
  const FORMER = formerVolumeIdLabels(IDENTITY);

  /** A container with `labels`, in `status`, created at `created`. */
  function labelled(
    containerId: string,
    status: string,
    created: string,
    labels: Record<string, string>,
  ): ContainerFacts {
    return {id: containerId, created, status, labels};
  }

  const EVERY_LABEL = {
    'vsch.local.repository': 'https://github.com/o/r/tree/a=b',
    'vsch.local.repository.volume': 'r-1',
    'vsch.local.repository.folder': 'r',
    'devcontainer.config_file': 'file:///workspaces/r/.devcontainer.json',
  };
  const EVERY_FORMER_LABEL = {
    ...EVERY_LABEL,
    'devcontainer.config_file': '/workspaces/r/.devcontainer.json',
  };

  it('F-0806 BR-5 (card #1979): a volume that holds an applied template has no repository, so its labels hold no empty one, which the CLI refuses', () => {
    const template = {...IDENTITY, repositoryPath: ''};
    deepStrictEqual(
      [
        volumeIdLabels(template, 'file:///workspaces/r/.devcontainer.json'),
        formerVolumeIdLabels(template),
      ],
      [
        [
          'vsch.local.repository.volume=r-1',
          'vsch.local.repository.folder=r',
          'devcontainer.config_file=file:///workspaces/r/.devcontainer.json',
        ],
        [
          'vsch.local.repository.volume=r-1',
          'vsch.local.repository.folder=r',
          'devcontainer.config_file=/workspaces/r/.devcontainer.json',
        ],
      ],
    );
  });

  it('F-0701 BR-3, BR-17: the repository, the volume, the folder and the configuration, and a query that needs them all', () => {
    deepStrictEqual(
      [LABELS, labelsDiscoveryArguments(LABELS.slice(0, 2))],
      [
        [
          'vsch.local.repository=https://github.com/o/r/tree/a=b',
          'vsch.local.repository.volume=r-1',
          'vsch.local.repository.folder=r',
          'devcontainer.config_file=file:///workspaces/r/.devcontainer.json',
        ],
        [
          'ps',
          '-a',
          '-q',
          '--no-trunc',
          '--filter',
          'label=vsch.local.repository=https://github.com/o/r/tree/a=b',
          '--filter',
          'label=vsch.local.repository.volume=r-1',
        ],
      ],
    );
  });

  it('the newest container with every label is used; one missing a label, or being removed, is not', () => {
    deepStrictEqual(
      [
        decideByLabels(LABELS, [
          labelled('a', 'exited', '2026-11-03T01:00:00Z', EVERY_LABEL),
          labelled('b', 'running', '2026-11-03T02:00:00Z', EVERY_LABEL),
          labelled('c', 'running', '2026-11-03T03:00:00Z', {
            ...EVERY_LABEL,
            'vsch.local.repository.folder': 's',
          }),
          labelled('d', 'removing', '2026-11-03T04:00:00Z', EVERY_LABEL),
        ]),
        decideByLabels(LABELS, []),
      ],
      [
        {kind: 'use', containerId: 'b', status: 'running', idLabels: LABELS},
        {kind: 'create'},
      ],
    );
  });

  it('F-0302 AC-16: a clone in a volume names its configuration by the URI it is given, and the 0.1.0 labels by the plain path', () => {
    deepStrictEqual(
      [
        LABELS[3],
        FORMER[3],
        JSON.stringify(LABELS.slice(0, 3)) ===
          JSON.stringify(FORMER.slice(0, 3)),
      ],
      [
        'devcontainer.config_file=file:///workspaces/r/.devcontainer.json',
        'devcontainer.config_file=/workspaces/r/.devcontainer.json',
        true,
      ],
    );
  });

  it('F-0302 AC-16: a container that has only the former labels is used with the former labels', () => {
    deepStrictEqual(
      decideByLabels(
        LABELS,
        [labelled('f', 'exited', '2026-11-03T01:00:00Z', EVERY_FORMER_LABEL)],
        FORMER,
      ),
      {kind: 'use', containerId: 'f', status: 'exited', idLabels: FORMER},
    );
  });

  it('F-0302 AC-16: with a current and a former container the current one is used with the current labels, whatever their ages', () => {
    deepStrictEqual(
      decideByLabels(
        LABELS,
        [
          labelled('n', 'exited', '2026-11-03T01:00:00Z', EVERY_LABEL),
          labelled('f', 'running', '2026-11-03T05:00:00Z', EVERY_FORMER_LABEL),
        ],
        FORMER,
      ),
      {kind: 'use', containerId: 'n', status: 'exited', idLabels: LABELS},
    );
  });

  it('F-0302 AC-16: with neither form, or without former labels to try, a container made the old way is not found', () => {
    deepStrictEqual(
      [
        decideByLabels(LABELS, [], FORMER),
        decideByLabels(LABELS, [
          labelled('f', 'running', '2026-11-03T05:00:00Z', EVERY_FORMER_LABEL),
        ]),
      ],
      [{kind: 'create'}, {kind: 'create'}],
    );
  });
});
