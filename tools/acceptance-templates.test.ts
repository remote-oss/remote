/**
 * @fileoverview The run's templates against a recording command runner, a fake layer fetch and a fake `fetch`.
 */

import {deepStrictEqual, rejects} from 'node:assert';
import {createHash} from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  CUSTOM_FEATURES_NAMESPACE,
  CUSTOM_NAMESPACE,
  type CustomFeatureCollection,
  featureMetadataText,
  ghcrLayer,
  type MirroredTemplate,
  manifestWithoutMetadata,
  MIRROR_NAMESPACE,
  MIRRORED_TEMPLATES,
  networkReason,
  orasArguments,
  ORAS_IMAGE,
  prepareRunTemplates,
  publishArguments,
  RUN_IMAGE_PLACEHOLDER,
  RUN_IMAGE_TEMPLATES,
  runIndexText,
  servedTemplatesFolder,
  templateLayerOf,
  UNLISTED_TEMPLATES,
  templateRegistryOf,
} from './acceptance-templates.ts';
import type {CommandResult, CommandRunner} from './command-runner.ts';
import {KEEPS_MODES} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  FEATURES_REFERENCE,
  KEPT_FEATURES,
  SNAPSHOT_FOLDER,
  TEMPLATES_REFERENCE,
} from './trim-template-index.ts';

/** The run's own templates the index lists, in name order. */
const CUSTOM_TEMPLATES = [
  'bare-lab',
  'mini',
  'options-lab',
  'paths-bare-lab',
  'paths-free-lab',
];

/** The folders of the run's own templates that are published: the listed ones and the unlisted, in name order. */
const PUBLISHED_TEMPLATES = [...CUSTOM_TEMPLATES, ...UNLISTED_TEMPLATES].sort();

/** The manifest `templates publish` gives a template: its config, a layer, and the annotation with its metadata. */
const MANIFEST = JSON.stringify({
  schemaVersion: 2,
  mediaType: 'application/vnd.oci.image.manifest.v1+json',
  config: {
    mediaType: 'application/vnd.devcontainers',
    digest: 'sha256:c',
    size: 2,
  },
  layers: [
    {
      mediaType: 'application/vnd.devcontainers.layer.v1+tar',
      digest: 'sha256:l',
      size: 10,
      annotations: {
        'org.opencontainers.image.title': 'devcontainer-template-x.tgz',
      },
    },
  ],
  annotations: {'dev.containers.metadata': '{"id":"x"}'},
});

/** A collection of the run's own Features at `namespace`, with `features`. */
function collectionOf(
  namespace: string,
  features: CustomFeatureCollection['features'],
): CustomFeatureCollection {
  return {
    namespace,
    name: namespace,
    repository: `https://github.com/owner/${namespace}`,
    features,
  };
}

/** The ids of the run's own Features in the registry, as `custom-features.json` lists them. */
const CUSTOM_FEATURE_IDS = [
  'remote-oss-run/features/lab-advised',
  'remote-oss-run/features/lab-depends-a',
  'remote-oss-run/features/lab-depends-e',
  'remote-oss-run/features/lab-options',
  'remote-oss-run/features/lab-plain',
  'remote-oss-community/features/add-community',
  'remote-oss-community/features/add-community-tool',
  'remote-oss-community/features/adobe-community-kit',
  'remote-oss-elsewhere/features/elsewhere-tool',
  'remote-oss-elsewhere/features/elsewhere-bare',
  'devcontainers-extra/features/extra-tool',
];

/** The folders of the run's published Features, in name order. */
const LAB_FEATURES = [
  'lab-advised',
  'lab-depends-a',
  'lab-depends-e',
  'lab-options',
  'lab-plain',
];

const LAYER = new TextEncoder().encode('a layer');

/** A template whose digest is the one of `LAYER`. */
const TEMPLATE: MirroredTemplate = {
  name: 'tiny',
  version: '1.2.3',
  layerDigest: `sha256:${createHash('sha256').update(LAYER).digest('hex')}`,
};

/** A layer fetch that counts its calls and gives `bytes`. */
function counting(bytes: Uint8Array = LAYER): {
  fetchLayer: (template: MirroredTemplate) => Promise<Uint8Array>;
  fetched: string[];
} {
  const fetched: string[] = [];
  return {
    fetchLayer: template => {
      fetched.push(template.name);
      return Promise.resolve(bytes);
    },
    fetched,
  };
}

/** The address a fake `fetch` was asked for. */
function urlOf(address: string | URL | Request): string {
  if (typeof address === 'string') {
    return address;
  }
  return address instanceof URL ? address.href : address.url;
}

/** A runner that records each call and succeeds. */
function recording(): {command: CommandRunner; calls: string[][]} {
  const calls: string[][] = [];
  return {
    command: (program, programArguments): CommandResult => {
      calls.push([program, ...programArguments]);
      return {
        status: 0,
        stdout: programArguments.includes('fetch') ? MANIFEST : '',
        stderr: '',
      };
    },
    calls,
  };
}

describe('the run templates', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'templates-unit-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  describe('templateRegistryOf', () => {
    it('tooling-57: the registry is named localhost with its port, which the CLI speaks plain HTTP to', () => {
      deepStrictEqual(templateRegistryOf('127.0.0.1:49200'), 'localhost:49200');
    });
  });

  describe('templateLayerOf', () => {
    it('tooling-57: a missing layer is fetched, checked and kept in the cache', async () => {
      const fetch = counting();
      const file = await templateLayerOf(folder, TEMPLATE, fetch.fetchLayer);
      deepStrictEqual(
        [fetch.fetched, path.basename(file), readFileSync(file)],
        [['tiny'], 'tiny-1.2.3.tar', Buffer.from(LAYER)],
      );
    });

    it('tooling-57: a cached layer that matches its digest is used without a fetch', async () => {
      writeFileSync(path.join(folder, 'tiny-1.2.3.tar'), LAYER);
      const fetch = counting();
      await templateLayerOf(folder, TEMPLATE, fetch.fetchLayer);
      deepStrictEqual(fetch.fetched, []);
    });

    it('tooling-57: a cached layer that does not match is fetched again and replaced', async () => {
      writeFileSync(path.join(folder, 'tiny-1.2.3.tar'), 'stale');
      const fetch = counting();
      const file = await templateLayerOf(folder, TEMPLATE, fetch.fetchLayer);
      deepStrictEqual(
        [fetch.fetched, readFileSync(file)],
        [['tiny'], Buffer.from(LAYER)],
      );
    });

    it('tooling-57: a fetched layer that does not match its digest fails the step, naming the template, and writes nothing', async () => {
      const cache = path.join(folder, 'cache');
      const failure = await templateLayerOf(
        cache,
        TEMPLATE,
        counting(new TextEncoder().encode('other')).fetchLayer,
      ).then(
        () => 'no failure',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
      deepStrictEqual(
        [failure, existsSync(cache)],
        [
          'the layer of the template tiny 1.2.3 does not match its digest',
          false,
        ],
      );
    });
  });

  describe('ghcrLayer', () => {
    it("tooling-57: the layer is read by its digest with the registry's anonymous pull token", async () => {
      const requests: string[] = [];
      function fakeFetch(
        address: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> {
        const headers = new Headers(init?.headers);
        requests.push(
          `${urlOf(address)} ${headers.get('Authorization') ?? ''}`,
        );
        return Promise.resolve(
          urlOf(address).includes('/token?')
            ? Response.json({token: 'pull-token'})
            : new Response(LAYER),
        );
      }
      const layer = await ghcrLayer(TEMPLATE, fakeFetch);
      deepStrictEqual(
        [requests, Buffer.from(layer)],
        [
          [
            `https://ghcr.io/token?scope=repository:${MIRROR_NAMESPACE}/tiny:pull `,
            `https://ghcr.io/v2/${MIRROR_NAMESPACE}/tiny/blobs/${TEMPLATE.layerDigest} Bearer pull-token`,
          ],
          Buffer.from(LAYER),
        ],
      );
    });

    it('tooling-57: a refused token fails, naming the repository and the status', async () => {
      await rejects(
        ghcrLayer(TEMPLATE, () =>
          Promise.resolve(new Response('', {status: 403})),
        ),
        /ghcr\.io gave no token for devcontainers\/templates\/tiny: 403/,
      );
    });

    it('tooling-57: a missing layer fails, naming the repository and the status', async () => {
      function fakeFetch(address: string | URL | Request): Promise<Response> {
        return Promise.resolve(
          urlOf(address).includes('/token?')
            ? Response.json({token: 'pull-token'})
            : new Response('', {status: 404}),
        );
      }
      await rejects(
        ghcrLayer(TEMPLATE, fakeFetch),
        /ghcr\.io gave no layer for devcontainers\/templates\/tiny: 404/,
      );
    });
  });

  describe('a request to ghcr.io that gets no answer (card #2927)', () => {
    /** A rejection as undici's `fetch` gives it: `fetch failed`, with the socket's error as its cause. */
    function dropped(cause: Error): Promise<Response> {
      return Promise.reject(new TypeError('fetch failed', {cause}));
    }

    it("#2927: the failure names the token request's address and the network's reason", async () => {
      await rejects(
        ghcrLayer(TEMPLATE, () => dropped(new Error('read ECONNRESET'))),
        {
          message: `https://ghcr.io/token?scope=repository:${MIRROR_NAMESPACE}/tiny:pull: fetch failed (read ECONNRESET)`,
        },
      );
    });

    it("#2927: a dropped layer request names the layer's address", async () => {
      function fakeFetch(address: string | URL | Request): Promise<Response> {
        return urlOf(address).includes('/token?')
          ? Promise.resolve(Response.json({token: 'pull-token'}))
          : dropped(new Error('connect ETIMEDOUT 140.82.112.33:443'));
      }
      await rejects(ghcrLayer(TEMPLATE, fakeFetch), {
        message: `https://ghcr.io/v2/${MIRROR_NAMESPACE}/tiny/blobs/${TEMPLATE.layerDigest}: fetch failed (connect ETIMEDOUT 140.82.112.33:443)`,
      });
    });

    it("#2927: the network's reason is the cause's code when its message is empty, its name with neither, and the message alone with no cause", () => {
      const coded = Object.assign(new Error(''), {code: 'ECONNREFUSED'});
      deepStrictEqual(
        [
          networkReason(new TypeError('fetch failed', {cause: coded})),
          networkReason(
            new TypeError('fetch failed', {cause: new RangeError('')}),
          ),
          networkReason(new TypeError('fetch failed')),
          networkReason('dropped'),
        ],
        [
          'fetch failed (ECONNREFUSED)',
          'fetch failed (RangeError)',
          'fetch failed',
          'dropped',
        ],
      );
    });
  });

  describe('runIndexText', () => {
    it("tooling-57: the snapshot's template ids move to the run's registry, Feature ids and other ids stay, and the run's own collections follow", () => {
      const snapshot = JSON.stringify({
        collections: [
          {
            sourceInformation: {ociReference: FEATURES_REFERENCE},
            features: [{id: `${FEATURES_REFERENCE}/git`, name: 'Git'}],
          },
          {
            sourceInformation: {ociReference: TEMPLATES_REFERENCE},
            templates: [
              {id: `${TEMPLATES_REFERENCE}/alpine`, name: 'Alpine'},
              {id: 'example.com/other/thing', name: 'Other'},
            ],
          },
        ],
      });
      const index = JSON.parse(
        runIndexText(
          snapshot,
          [
            {id: 'mini', name: 'Mini'},
            {id: 'options-lab', name: 'Options Lab'},
          ],
          [
            collectionOf('run/features', [
              {id: 'lab-options', name: 'Lab Options'},
              {id: 'lab-plain', name: 'Lab Plain'},
            ]),
            collectionOf('other/features', [{id: 'third', name: 'Third'}]),
          ],
          'localhost:49200',
        ),
      ) as {
        collections: Array<{
          sourceInformation: {ociReference: string};
          features?: Array<{id: string; name: string}>;
          templates?: Array<{id: string; name: string}>;
        }>;
      };
      deepStrictEqual(
        index.collections.map(collection => [
          collection.sourceInformation.ociReference,
          (collection.features ?? collection.templates ?? []).map(entry => [
            entry.id,
            entry.name,
          ]),
        ]),
        [
          [FEATURES_REFERENCE, [[`${FEATURES_REFERENCE}/git`, 'Git']]],
          [
            TEMPLATES_REFERENCE,
            [
              [`localhost:49200/${MIRROR_NAMESPACE}/alpine`, 'Alpine'],
              ['example.com/other/thing', 'Other'],
            ],
          ],
          [
            `localhost:49200/${CUSTOM_NAMESPACE}`,
            [
              [`localhost:49200/${CUSTOM_NAMESPACE}/mini`, 'Mini'],
              [
                `localhost:49200/${CUSTOM_NAMESPACE}/options-lab`,
                'Options Lab',
              ],
            ],
          ],
          [
            'localhost:49200/run/features',
            [
              ['localhost:49200/run/features/lab-options', 'Lab Options'],
              ['localhost:49200/run/features/lab-plain', 'Lab Plain'],
            ],
          ],
          [
            'localhost:49200/other/features',
            [['localhost:49200/other/features/third', 'Third']],
          ],
        ],
      );
    });

    it('tooling-61: each Features collection names its own source and repository, for the owner a Feature list shows', () => {
      const index = JSON.parse(
        runIndexText(
          '{"collections":[]}',
          [],
          [
            collectionOf('run/features', []),
            collectionOf('other/features', []),
          ],
          'localhost:49200',
        ),
      ) as {collections: Array<{sourceInformation: unknown}>};
      deepStrictEqual(
        index.collections.slice(-2).map(each => each.sourceInformation),
        [
          {
            name: 'run/features',
            repository: 'https://github.com/owner/run/features',
            ociReference: 'localhost:49200/run/features',
          },
          {
            name: 'other/features',
            repository: 'https://github.com/owner/other/features',
            ociReference: 'localhost:49200/other/features',
          },
        ],
      );
    });
  });

  describe('featureMetadataText', () => {
    it("tooling-62: the run's registry is written in place of every placeholder, and nothing else changes", () => {
      deepStrictEqual(
        featureMetadataText(
          '{"dependsOn": {"${registry}/a/b:1": {}, "${registry}/a/c:1": {}}, "id": "x"}',
          'localhost:49200',
        ),
        '{"dependsOn": {"localhost:49200/a/b:1": {}, "localhost:49200/a/c:1": {}}, "id": "x"}',
      );
    });
  });

  describe('publishArguments', () => {
    it('tooling-57: the CLI publishes the templates or the Features of a source folder into a namespace of the registry', () => {
      deepStrictEqual(
        (['templates', 'features'] as const).map(kind =>
          publishArguments('/cli.js', kind, '/src', 'localhost:1', 'a/b'),
        ),
        (['templates', 'features'] as const).map(kind => [
          '/cli.js',
          kind,
          'publish',
          '/src',
          '-r',
          'localhost:1',
          '-n',
          'a/b',
        ]),
      );
    });
  });

  describe('the template without metadata', () => {
    it('tooling-82: a manifest without its metadata annotation keeps its config and layers, and an annotation of the layer, and loses the annotations object when that was its only key', () => {
      interface Manifest {
        annotations?: unknown;
        config: unknown;
        layers: unknown;
      }
      const original = JSON.parse(MANIFEST) as Manifest;
      const without = JSON.parse(manifestWithoutMetadata(MANIFEST)) as Manifest;
      const other = JSON.parse(
        manifestWithoutMetadata(
          JSON.stringify({
            layers: [],
            annotations: {'dev.containers.metadata': 'x', 'other.key': 'y'},
          }),
        ),
      ) as {annotations?: unknown};
      deepStrictEqual(
        [
          without.annotations,
          without.config,
          without.layers,
          other.annotations,
        ],
        [undefined, original.config, original.layers, {'other.key': 'y'}],
      );
    });

    it('tooling-82: the oras commands run in the pinned image on the host network, with the folder mounted only when asked', () => {
      deepStrictEqual(
        [
          orasArguments(['manifest', 'fetch', 'r/x:latest']),
          orasArguments(['manifest', 'push', 'r/x:latest', '/work/x.json'], {
            folder: '/run/oras',
          }),
          ORAS_IMAGE.includes('@sha256:'),
        ],
        [
          [
            'run',
            '--rm',
            '--network',
            'host',
            ORAS_IMAGE,
            'manifest',
            'fetch',
            'r/x:latest',
          ],
          [
            'run',
            '--rm',
            '--network',
            'host',
            '-v',
            '/run/oras:/work',
            ORAS_IMAGE,
            'manifest',
            'push',
            'r/x:latest',
            '/work/x.json',
          ],
          true,
        ],
      );
    });

    it('tooling-82: the fixture is a published template of the run that the index does not list, and its metadata names an optional directory', () => {
      const folderOfFixture = path.join(
        REPOSITORY_ROOT,
        SNAPSHOT_FOLDER,
        'custom',
        'src',
        'no-metadata-lab',
      );
      const metadata = JSON.parse(
        readFileSync(
          path.join(folderOfFixture, 'devcontainer-template.json'),
          'utf8',
        ),
      ) as {id: string; optionalPaths: string[]};
      deepStrictEqual(
        [
          UNLISTED_TEMPLATES,
          CUSTOM_TEMPLATES.includes('no-metadata-lab'),
          metadata.id,
          metadata.optionalPaths,
          readFileSync(path.join(folderOfFixture, 'extra', 'kept.txt'), 'utf8'),
        ],
        [['no-metadata-lab'], false, 'no-metadata-lab', ['extra/'], 'kept\n'],
      );
    });
  });

  describe('prepareRunTemplates', () => {
    /** The snapshot copied into a root, with the run's folder and the recording command. */
    function preparedRun(): {
      root: string;
      runFolder: string;
      command: CommandRunner;
      calls: string[][];
    } {
      const root = path.join(folder, 'root');
      cpSync(
        path.join(REPOSITORY_ROOT, SNAPSHOT_FOLDER),
        path.join(root, SNAPSHOT_FOLDER),
        {recursive: true},
      );
      const {command, calls} = recording();
      return {root, runFolder: path.join(folder, 'run'), command, calls};
    }

    it("tooling-57: each layer is unpacked, both collections are published with the package's CLI, and the run's index is written where the host serves it", async () => {
      const {root, runFolder, command, calls} = preparedRun();
      const registry = await prepareRunTemplates(
        command,
        root,
        runFolder,
        '127.0.0.1:49200',
        counting().fetchLayer,
        [TEMPLATE],
        'remote-oss-acceptance-devcontainer:run-1',
      );
      const bundledCli = path.join(
        root,
        'packages/remote-containers/dist/devcontainers-cli/devcontainer.js',
      );
      const index = JSON.parse(
        readFileSync(
          path.join(
            servedTemplatesFolder(runFolder),
            'devcontainer-index.json',
          ),
          'utf8',
        ),
      ) as {
        collections: Array<{
          features?: Array<{id: string}>;
          templates?: Array<{id: string}>;
        }>;
      };
      const featureCollections = index.collections.slice(-4);
      const templates = index.collections.at(-5);
      deepStrictEqual(
        [
          registry,
          calls,
          readdirSync(
            path.join(runFolder, 'templates', 'custom', 'src'),
          ).sort(),
          readFileSync(
            path.join(runFolder, 'templates', 'oras', 'no-metadata-lab.json'),
            'utf8',
          ),
          templates?.templates?.map(template => template.id),
          featureCollections.flatMap(collection =>
            (collection.features ?? []).map(feature => feature.id),
          ),
        ],
        [
          'localhost:49200',
          [
            [
              'tar',
              '-xf',
              path.join(root, '.vscode-test', 'templates', 'tiny-1.2.3.tar'),
              '-C',
              path.join(runFolder, 'templates', 'mirror', 'src', 'tiny'),
            ],
            [
              process.execPath,
              ...publishArguments(
                bundledCli,
                'templates',
                path.join(runFolder, 'templates', 'mirror', 'src'),
                'localhost:49200',
                MIRROR_NAMESPACE,
              ),
            ],
            [
              process.execPath,
              ...publishArguments(
                bundledCli,
                'templates',
                path.join(runFolder, 'templates', 'custom', 'src'),
                'localhost:49200',
                CUSTOM_NAMESPACE,
              ),
            ],
            [
              'docker',
              ...orasArguments([
                'manifest',
                'fetch',
                '--plain-http',
                'localhost:49200/remote-oss-run/custom/no-metadata-lab:latest',
              ]),
            ],
            [
              'docker',
              ...orasArguments(
                [
                  'manifest',
                  'push',
                  '--plain-http',
                  'localhost:49200/remote-oss-run/custom/no-metadata-lab:latest',
                  '/work/no-metadata-lab.json',
                ],
                {folder: path.join(runFolder, 'templates', 'oras')},
              ),
            ],
            [
              process.execPath,
              ...publishArguments(
                bundledCli,
                'features',
                path.join(runFolder, 'templates', 'features', 'src'),
                'localhost:49200',
                CUSTOM_FEATURES_NAMESPACE,
              ),
            ],
            ...[1, 2].map(() => [
              process.execPath,
              ...publishArguments(
                bundledCli,
                'features',
                path.join(runFolder, 'templates', 'features-majors', 'src'),
                'localhost:49200',
                CUSTOM_FEATURES_NAMESPACE,
              ),
            ]),
          ],
          PUBLISHED_TEMPLATES,
          manifestWithoutMetadata(MANIFEST),
          CUSTOM_TEMPLATES.map(
            name => `localhost:49200/${CUSTOM_NAMESPACE}/${name}`,
          ),
          CUSTOM_FEATURE_IDS.map(featureId => `localhost:49200/${featureId}`),
        ],
      );
    });

    it('tooling-119: lab-majors is published twice from a folder of its own, at 1.0.0 and then 2.0.0, and the run’s index does not list it', async () => {
      const {root, runFolder, calls} = preparedRun();
      const majors = path.join(
        runFolder,
        'templates',
        'features-majors',
        'src',
        'lab-majors',
        'devcontainer-feature.json',
      );
      const versions: string[] = [];
      function command(
        program: string,
        parameters: readonly string[],
      ): CommandResult {
        calls.push([program, ...parameters]);
        if (parameters.includes(path.dirname(path.dirname(majors)))) {
          versions.push(
            (JSON.parse(readFileSync(majors, 'utf8')) as {version: string})
              .version,
          );
        }
        return {
          status: 0,
          stdout: parameters.includes('fetch') ? MANIFEST : '',
          stderr: '',
        };
      }
      await prepareRunTemplates(
        command,
        root,
        runFolder,
        '127.0.0.1:49202',
        counting().fetchLayer,
        [],
        'remote-oss-acceptance-devcontainer:run-1',
      );
      const index = JSON.parse(
        readFileSync(
          path.join(
            servedTemplatesFolder(runFolder),
            'devcontainer-index.json',
          ),
          'utf8',
        ),
      ) as {collections: Array<{features?: Array<{id: string}>}>};
      deepStrictEqual(
        [
          versions,
          index.collections
            .flatMap(collection =>
              (collection.features ?? []).map(feature => feature.id),
            )
            .filter(featureId => featureId.includes('lab-majors')),
          JSON.parse(readFileSync(majors, 'utf8')),
        ],
        [
          ['1.0.0', '2.0.0'],
          [],
          {
            id: 'lab-majors',
            version: '2.0.0',
            name: 'Lab Majors',
            description:
              "The acceptance run's own Feature published at two majors.",
          },
        ],
      );
    });

    it('tooling-81: the packaged mini and no-metadata-lab name the run dev container image, and the fixtures name only the placeholder', async () => {
      const {root, runFolder, command} = preparedRun();
      const imageTag = 'remote-oss-acceptance-devcontainer:run-1';
      await prepareRunTemplates(
        command,
        root,
        runFolder,
        '127.0.0.1:49201',
        counting().fetchLayer,
        [],
        imageTag,
      );
      const seen = RUN_IMAGE_TEMPLATES.map(name => {
        const fixture = path.join(
          REPOSITORY_ROOT,
          SNAPSHOT_FOLDER,
          'custom',
          'src',
          name,
          '.devcontainer',
          'devcontainer.json',
        );
        const packaged = path.join(
          runFolder,
          'templates',
          'custom',
          'src',
          name,
          '.devcontainer',
          'devcontainer.json',
        );
        return [
          readFileSync(packaged, 'utf8').includes(`"image": "${imageTag}"`),
          readFileSync(packaged, 'utf8').includes(RUN_IMAGE_PLACEHOLDER),
          readFileSync(fixture, 'utf8').includes(`"${RUN_IMAGE_PLACEHOLDER}"`),
        ];
      });
      deepStrictEqual(seen, [
        [true, false, true],
        [true, false, true],
      ]);
    });

    it('tooling-81: a publish without the run image fails before running anything, so a republish cannot name the placeholder', async () => {
      const {root, runFolder, command, calls} = preparedRun();
      const error: unknown = await prepareRunTemplates(
        command,
        root,
        runFolder,
        '127.0.0.1:49202',
        counting().fetchLayer,
        [],
      ).catch((failure: unknown) => failure);
      deepStrictEqual(
        [error instanceof Error && error.message, calls],
        [
          'the run dev container image is missing, and the mini and no-metadata-lab templates name it',
          [],
        ],
      );
    });
  });

  describe('the pinned data', () => {
    it("tooling-61: the snapshot holds the specification's templates with every mirrored one, and only the Features the cut keeps", () => {
      const snapshot = JSON.parse(
        readFileSync(
          path.join(
            REPOSITORY_ROOT,
            SNAPSHOT_FOLDER,
            'devcontainer-index.json',
          ),
          'utf8',
        ),
      ) as {
        collections: Array<{
          sourceInformation: {ociReference: string};
          features?: Array<{id: string; name: string}>;
          templates?: Array<{id: string; version: string}>;
        }>;
      };
      const specification = snapshot.collections.find(
        collection =>
          collection.sourceInformation.ociReference === TEMPLATES_REFERENCE,
      );
      deepStrictEqual(
        [
          MIRRORED_TEMPLATES.map(
            template =>
              specification?.templates?.find(
                each => each.id === `${TEMPLATES_REFERENCE}/${template.name}`,
              )?.version,
          ),
          snapshot.collections.flatMap(collection =>
            (collection.features ?? []).map(feature => feature.id),
          ),
          snapshot.collections.map(collection =>
            Object.keys(collection).sort().join(),
          ),
        ],
        [
          MIRRORED_TEMPLATES.map(template => template.version),
          KEPT_FEATURES.map(name => `${FEATURES_REFERENCE}/${name}`),
          snapshot.collections.map(collection =>
            collection === specification
              ? 'sourceInformation,templates'
              : 'features,sourceInformation',
          ),
        ],
      );
    });

    it("tooling-57: the snapshot's folder carries the collection's licence and its source note", () => {
      const fixtures = path.join(REPOSITORY_ROOT, SNAPSHOT_FOLDER);
      deepStrictEqual(
        [
          readFileSync(path.join(fixtures, 'LICENSE'), 'utf8').includes(
            'MIT License',
          ),
          readFileSync(path.join(fixtures, 'SOURCE.md'), 'utf8').includes(
            'https://containers.dev/static/devcontainer-index.json',
          ),
        ],
        [true, true],
      );
    });

    it("tooling-61: the run's own templates have the shapes the later wizard rows need", () => {
      const templates = path.join(
        REPOSITORY_ROOT,
        SNAPSHOT_FOLDER,
        'custom',
        'src',
      );
      function read(name: string) {
        return JSON.parse(
          readFileSync(
            path.join(templates, name, 'devcontainer-template.json'),
            'utf8',
          ),
        ) as {
          id: string;
          options?: Record<
            string,
            {
              type: string;
              enum?: string[];
              default: unknown;
              description?: string;
              proposals?: string[];
            }
          >;
          optionalPaths?: string[];
        };
      }
      const optionsLab = read('options-lab');
      deepStrictEqual(
        [
          readdirSync(templates).sort(),
          readdirSync(templates).map(name => read(name).id),
          Object.entries(optionsLab.options ?? {}).map(([name, option]) => [
            name,
            option.type,
            option.enum ?? option.proposals ?? null,
            option.default,
            option.description ?? null,
          ]),
          optionsLab.optionalPaths,
          Object.keys(read('paths-free-lab').options ?? {}),
          read('paths-free-lab').optionalPaths,
          read('bare-lab').options,
          read('bare-lab').optionalPaths,
        ],
        [
          PUBLISHED_TEMPLATES,
          PUBLISHED_TEMPLATES,
          [
            ['flavour', 'string', ['a', 'b', 'c'], 'b', 'Flavour:'],
            ['channel', 'string', ['stable', 'edge'], 'stable', 'Channel:'],
            ['motto', 'string', null, 'plain', 'Motto:'],
            ['withDocs', 'boolean', null, true, 'With docs'],
            ['withTests', 'boolean', null, false, 'With tests'],
            ['quiet', 'boolean', null, false, null],
          ],
          ['zeta.txt', 'docs/*', 'alpha.txt'],
          ['size'],
          undefined,
          undefined,
          undefined,
        ],
      );
    });

    it("tooling-61: the run's own Features are two published folders, each with an install script that writes its environment, and a second owner's three listed, whose labels sort differently without regard to case than by code unit", () => {
      const fixtures = path.join(REPOSITORY_ROOT, SNAPSHOT_FOLDER);
      const sources = path.join(fixtures, 'custom-features', 'src');
      function metadata(name: string) {
        return JSON.parse(
          readFileSync(
            path.join(sources, name, 'devcontainer-feature.json'),
            'utf8',
          ),
        ) as {id: string; name: string; options?: object};
      }
      const community = JSON.parse(
        readFileSync(
          path.join(fixtures, 'custom-community-features.json'),
          'utf8',
        ),
      ) as CustomFeatureCollection;
      const labels = community.features.map(feature => feature.name as string);
      deepStrictEqual(
        [
          readdirSync(sources).sort(),
          readdirSync(sources).map(name => [
            metadata(name).id,
            metadata(name).name,
            Object.keys(metadata(name).options ?? {}),
          ]),
          readdirSync(sources).map(name =>
            readFileSync(path.join(sources, name, 'install.sh'), 'utf8'),
          ),
          KEEPS_MODES
            ? statSync(path.join(sources, 'lab-options', 'install.sh')).mode &
              0o111
            : undefined,
          community.namespace,
          [...labels].sort(),
          [...labels].sort((left, right) =>
            left.toLowerCase().localeCompare(right.toLowerCase()),
          ),
        ],
        [
          LAB_FEATURES,
          [
            ['lab-advised', 'Lab Advised', []],
            ['lab-depends-a', 'Lab Depends A', []],
            ['lab-depends-e', 'Lab Depends E', []],
            [
              'lab-options',
              'Lab Options',
              ['enabled', 'verbose', 'level', 'tone', 'installPath'],
            ],
            ['lab-plain', 'Lab Plain', []],
          ],
          LAB_FEATURES.map(
            featureId =>
              `#!/bin/sh\nset -e\nmkdir -p /usr/local/share/remote-oss-run\nenv > /usr/local/share/remote-oss-run/${featureId}.env\n`,
          ),
          KEEPS_MODES ? 0o111 : undefined,
          'remote-oss-community/features',
          ['Add Community Tool', 'Adobe Community Kit', 'add-community'],
          ['Add Community Tool', 'add-community', 'Adobe Community Kit'],
        ],
      );
    });

    it('tooling-57: no package names a file outside its own folder, so the test data reaches no VSIX', () => {
      const packages = path.join(REPOSITORY_ROOT, 'packages');
      const outside = readdirSync(packages).flatMap(name => {
        const manifestFile = path.join(packages, name, 'package.json');
        if (!existsSync(manifestFile)) {
          return [];
        }
        const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
          files?: string[];
        };
        return (manifest.files ?? [])
          .filter(entry => entry.includes('..') || entry.startsWith('/'))
          .map(entry => `${name}: ${entry}`);
      });
      deepStrictEqual(outside, []);
    });
  });
});
