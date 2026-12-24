/**
 * @fileoverview Clone Repository in Container Volume and the shared `vscode` cache volume (card #6079, F-0419 AC-32): a
 * clone's container mounts the volume `vscode` at `/vscode` beside its repository volume at `/workspaces`, for an image
 * configuration and for a Compose one (not a volume of the Compose project's own), and with `cacheVolume` false it has
 * the repository volume only and the clone creates no `vscode` volume.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  docker,
  removeComposeContainers,
  serviceContainerOf,
  serviceLines,
} from '../windows/compose-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {variable, waitFor} from '../windows/harness.ts';
import {dialogOf, pressEscape} from '../windows/renderer.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {
  dockerLines,
  removeClone,
  startClone,
  volumeOf,
} from './volume-clones.ts';

/** The repository with an image configuration, the one with a Compose configuration and the one cloned with the cache off: each is its folder under `/workspaces`, its window and, for the Compose one, its project. */
const IMAGE = 'c6079-image';
const COMPOSE = 'c6079-compose';
const CACHE_OFF = 'c6079-off';

/** The setting that turns the cache volume off. */
const CACHE_SETTING = 'dev.containers.cacheVolume';

/** The image the bootstrap container of a clone runs, which mounts the repository volume as the clone's container does. */
const BOOTSTRAP_IMAGE = 'vsc-volume-bootstrap:latest';

/** The files of a repository with an image configuration. */
function imageFilesOf(name: string) {
  return {
    '.devcontainer/devcontainer.json': JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      workspaceFolder: `/workspaces/${name}`,
    }),
  };
}

/** The files of a repository with a Compose configuration. */
function composeFilesOf(name: string) {
  return {
    '.devcontainer/devcontainer.json': JSON.stringify({
      name,
      dockerComposeFile: ['../docker-compose.yml'],
      service: 'app',
      workspaceFolder: `/workspaces/${name}`,
    }),
    'docker-compose.yml': `services:\n${serviceLines('app').join('\n')}\n`,
  };
}

describe('Clone Repository in Container Volume and the shared vscode volume (card #6079, F-0419)', function () {
  this.timeout(2_400_000);
  let served: ServedRepositories;

  before(async () => {
    served = await startServedRepositories('clone-cache', [
      {name: IMAGE, files: imageFilesOf(IMAGE)},
      {name: COMPOSE, files: composeFilesOf(COMPOSE)},
      {name: CACHE_OFF, files: imageFilesOf(CACHE_OFF)},
    ]);
    for (const name of [IMAGE, COMPOSE, CACHE_OFF]) {
      await removeClone(served.urlOf(name));
    }
  });

  // A row closes its windows at its end; one that fails before then would leave them for the rows after it.
  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  /** Closes the windows the row opened and removes the clones' containers and volumes. */
  async function cleanUp() {
    await closeWindowsBut(kept, pressEscape);
    await removeComposeContainers();
    for (const name of [IMAGE, COMPOSE, CACHE_OFF]) {
      await removeClone(served.urlOf(name));
    }
  }
  afterEach(async () => {
    await setUserSetting(CACHE_SETTING, undefined);
    await cleanUp();
  });

  after(async () => {
    await served.stop();
  });

  /** The name of the volume that container `container` mounts at `destination`; empty when it mounts none there. */
  function mountNameAt(
    container: string,
    destination: string,
  ): Promise<string> {
    return docker(
      'inspect',
      '--format',
      `{{range .Mounts}}{{if eq .Destination "${destination}"}}{{.Name}}{{end}}{{end}}`,
      container,
    );
  }

  /** The id of the clone's container that is not its bootstrap one: the one that mounts the repository volume `volume` and runs another image. */
  async function cloneContainerOf(volume: string): Promise<string> {
    for (const container of await dockerLines(
      'ps',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      `volume=${volume}`,
    )) {
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        container,
      );
      if (image !== BOOTSTRAP_IMAGE) {
        return container;
      }
    }
    return '';
  }

  /**
   * Clones `name` and gives what its container mounts: the name of its mount at `/vscode`, empty when it has none, and
   * whether the mount at `/workspaces` is the repository's own volume. A clone that gives no container is a value to
   * compare: the two empty and false.
   */
  async function mountsOfClone(name: string): Promise<[string, boolean]> {
    const url = served.urlOf(name);
    await startClone(url);
    const compose = name === COMPOSE;
    await waitFor(
      'the container of the clone or a dialog',
      async () =>
        (compose
          ? await serviceContainerOf(name, 'app')
          : await cloneContainerOf(await volumeOf(url))) !== '' ||
        (await dialogOf(name).catch(() => undefined)) !== undefined,
      900_000,
    ).catch(() => undefined);
    const container = compose
      ? await serviceContainerOf(name, 'app')
      : await cloneContainerOf(await volumeOf(url));
    if (container === '') {
      return ['', false];
    }
    return [
      await mountNameAt(container, '/vscode'),
      (await mountNameAt(container, '/workspaces')) === (await volumeOf(url)),
    ];
  }

  it('F-0419 AC-32 (c6079-cache): a clone with an image configuration and one with a Compose configuration mount the shared vscode volume at /vscode beside the repository volume at /workspaces, and a clone with cacheVolume false has no mount at /vscode and creates no vscode volume', async () => {
    const image = await mountsOfClone(IMAGE);
    const compose = await mountsOfClone(COMPOSE);
    // The volume is shared, so a clone can only be shown to create none while it is absent; one still in use stays.
    await cleanUp();
    await docker('volume', 'rm', 'vscode').catch(() => '');
    await setUserSetting(CACHE_SETTING, false);
    const before = await dockerLines('volume', 'ls', '--quiet');
    const [vscode, workspaces] = await mountsOfClone(CACHE_OFF);
    const after = await dockerLines('volume', 'ls', '--quiet');
    deepStrictEqual(
      {
        image,
        compose,
        cacheOff: {
          vscode,
          workspaces,
          created: after.includes('vscode') && !before.includes('vscode'),
        },
      },
      {
        image: ['vscode', true],
        compose: ['vscode', true],
        cacheOff: {vscode: '', workspaces: true, created: false},
      },
    );
  });
});
