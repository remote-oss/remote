import {deepStrictEqual} from 'node:assert';
import {
  customExploreDefinitionText,
  ensureExploreDefinition,
  EXPLORE_BASE_IMAGE,
  EXPLORE_IMAGE_VARIABLE,
  EXPLORE_VOLUME_VARIABLE,
  type ExploreDefinitionPorts,
  exploreDefinitionText,
  exploreIdLabels,
  exploredVolumeNameValid,
} from '../../src/volumes/explore-definition.ts';

/** A storage folder held in memory: its files by path, and the ports the definition is written through. */
function storeOf(): {
  files: Map<string, string>;
  ports: ExploreDefinitionPorts;
} {
  const files = new Map<string, string>();
  return {
    files,
    ports: {
      storageFolder: '/storage/u',
      join: (...parts: string[]) => parts.join('/'),
      exists: (file: string) => Promise.resolve(files.has(file)),
      write: (file: string, text: string) => {
        files.set(file, text);
        return Promise.resolve();
      },
    },
  };
}

describe('the definition Explore a Volume opens a volume in (card containers-155)', () => {
  it('F-0705 BR-4, BR-8: the definition is the pinned base-alpine image as root with the volume at /volume read from the variable of the run, naming no volume and no Docker socket, and it turns extension recommendations off', () => {
    deepStrictEqual(
      [
        JSON.parse(exploreDefinitionText()) as Record<string, unknown>,
        exploreDefinitionText().includes('docker.sock'),
      ],
      [
        {
          name: 'Inspect Volume',
          image: EXPLORE_BASE_IMAGE,
          remoteUser: 'root',
          workspaceMount: `source=\${localEnv:${EXPLORE_VOLUME_VARIABLE}},target=/volume,type=volume`,
          workspaceFolder: '/volume',
          customizations: {
            vscode: {settings: {'extensions.ignoreRecommendations': true}},
          },
        },
        false,
      ],
    );
  });

  it('F-0705 BR-4 (decision Q2 option a): the base is base-alpine release v0.4.17 on Alpine 3.20, pinned by its digest, not a moving tag', () => {
    deepStrictEqual(
      EXPLORE_BASE_IMAGE,
      'mcr.microsoft.com/devcontainers/base:0.210.5-alpine3.20@sha256:f1cb8e3d768ee56f9101c8782aac43305d48d4367555cb4c0ebb5a62830feae4',
    );
  });

  it('F-0705 BR-5: the labels of the reuse key are the volume and the definition’s configuration', () => {
    deepStrictEqual(exploreIdLabels('data', '/t/devcontainer.json'), [
      'vsch.local.volume=data',
      'devcontainer.config_file=/t/devcontainer.json',
    ]);
  });

  it('F-0705 BR-4: the definition is written once, in the folder of its version, and an edit of it stays', async () => {
    const {files, ports} = storeOf();
    const first = await ensureExploreDefinition(ports, '');
    const written = [...files.values()];
    files.set(first.configFile, '{"edited": true}');
    const second = await ensureExploreDefinition(ports, '');
    deepStrictEqual(
      [
        first.folder,
        first.configFile,
        second.configFile,
        written,
        [...files.values()],
      ],
      [
        '/storage/u/inspect-volume/2',
        '/storage/u/inspect-volume/2/.devcontainer/devcontainer.json',
        '/storage/u/inspect-volume/2/.devcontainer/devcontainer.json',
        [exploreDefinitionText()],
        ['{"edited": true}'],
      ],
    );
  });

  it('F-0705 BR-6 (card #4200): with a configured image the custom definition is the default one with the image read from its variable of the run, written once in its own folder beside the default, and an edit of either stays', async () => {
    const {files, ports} = storeOf();
    const custom = await ensureExploreDefinition(ports, 'alpine:3.20');
    const plain = await ensureExploreDefinition(ports, '');
    const written = Object.fromEntries(files);
    files.set(custom.configFile, '{"edited": "custom"}');
    files.set(plain.configFile, '{"edited": "default"}');
    await ensureExploreDefinition(ports, 'other:1');
    await ensureExploreDefinition(ports, '');
    deepStrictEqual(
      {
        folders: [custom.folder, plain.folder],
        text: JSON.parse(customExploreDefinitionText()) as unknown,
        written,
        files: Object.fromEntries(files),
      },
      {
        folders: [
          '/storage/u/inspect-volume/2/custom',
          '/storage/u/inspect-volume/2',
        ],
        text: {
          ...(JSON.parse(exploreDefinitionText()) as Record<string, unknown>),
          image: `\${localEnv:${EXPLORE_IMAGE_VARIABLE}}`,
        },
        written: {
          '/storage/u/inspect-volume/2/custom/.devcontainer/devcontainer.json':
            customExploreDefinitionText(),
          '/storage/u/inspect-volume/2/.devcontainer/devcontainer.json':
            exploreDefinitionText(),
        },
        files: {
          '/storage/u/inspect-volume/2/custom/.devcontainer/devcontainer.json':
            '{"edited": "custom"}',
          '/storage/u/inspect-volume/2/.devcontainer/devcontainer.json':
            '{"edited": "default"}',
        },
      },
    );
  });

  it('F-0705 BR-2: a volume name with a character Docker refuses, or one that starts with a symbol, is not a name', () => {
    deepStrictEqual(
      ['data', 'v1_a.b-c', 'a,b', '-x', 'a b', '${x}', ''].map(
        exploredVolumeNameValid,
      ),
      [true, true, false, false, false, false, false],
    );
  });
});
