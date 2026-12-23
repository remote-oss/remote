/**
 * @fileoverview F-0413 AC-35, AC-36 and AC-59: what the generated override file and the mounts give a Compose
 * container (card #5865).
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {closeWindow, reopenInContainer, variable} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {dialogOf} from '../windows/renderer.ts';
import {
  composeFolder,
  dockerRun,
  newestOverridePath,
  openedCompose,
  removeComposeContainers,
  runLabels,
} from '../windows/compose-support.ts';

/** How long the container is watched after the connect before its state is read, in milliseconds. */
const WATCHED_MILLISECONDS = 30_000;

/** What `docker inspect` says of one mount. */
interface InspectedMount {
  Name?: string;
  Source: string;
  Destination: string;
  Type: string;
}

/** The text of the newest override file, or nothing when the extension generated none. */
function newestOverrideText(): string {
  const file = newestOverridePath();
  return file === undefined ? '' : readFileSync(file, 'utf8');
}

/** The lines of `text` below the line that opens the service `service`, up to the next key at its own indent or above. */
function linesOfService(text: string, service: string): string[] {
  const lines = text.split('\n');
  const start = lines.findIndex(line =>
    [`${service}:`, `'${service}':`].includes(line.trim()),
  );
  const indent = lines[start]?.search(/\S/) ?? 0;
  const below = lines.slice(start + 1);
  // A multi-line string value of the entrypoint has lines at the margin, which are not keys.
  const end = below.findIndex(
    line => /^\s*['\w-]+['"]?:/.test(line) && line.search(/\S/) <= indent,
  );
  return end === -1 ? below : below.slice(0, end);
}

/** The mounts of container `containerId`. */
async function mountsOf(containerId: string): Promise<InspectedMount[]> {
  return JSON.parse(
    await dockerRun('inspect', '--format', '{{json .Mounts}}', containerId),
  ) as InspectedMount[];
}

/** A compose file whose `app` runs `command`, or the image's own command when none is given, with the workspace mounted when `workspaceVolume` is given, and a `db`. */
function composeTextOf(
  command: string | undefined,
  workspaceVolume: string | undefined,
): string {
  return [
    'services:',
    '  app:',
    `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
    ...(command === undefined ? [] : [`    command: ${command}`]),
    ...(workspaceVolume === undefined
      ? []
      : ['    volumes:', `      - "${workspaceVolume}"`]),
    '    labels:',
    runLabels(),
    '  db:',
    `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
    '    command: sleep infinity',
    '    labels:',
    runLabels(),
    '',
  ].join('\n');
}

describe('what the generated override file and the mounts give a Compose container (card #5865, F-0413)', function () {
  this.timeout(600_000);

  afterEach(removeComposeContainers);

  it('F-0413 AC-35 (c5865-override-command): overrideCommand true keeps a service that would exit running, and the override file gives the service an entrypoint and an empty command', async () => {
    const name = 'c5865-override-command';
    // The 7.E7 case: `app` has no command, entrypoint, tty or stdin_open of its own, so the image's own command (a shell with
    // no terminal) ends at once unless overrideCommand keeps the container up.
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeTextOf(undefined, `..:/workspaces/${name}`),
      configuration: {overrideCommand: true},
    });
    const window = await openFolderWindow(folder);
    try {
      const connected = await reopenInContainer(window).then(
        () => true,
        () => false,
      );
      await new Promise(resolve => setTimeout(resolve, WATCHED_MILLISECONDS));
      const service = linesOfService(newestOverrideText(), 'app');
      deepStrictEqual(
        [
          connected,
          connected ? await dialogOf(window) : undefined,
          await dockerRun(
            'ps',
            '--all',
            '--filter',
            `label=devcontainer.local_folder=${folder}`,
            '--filter',
            'label=com.docker.compose.service=app',
            '--format',
            '{{.State}}',
          ),
          service.some(line => /^\s+entrypoint:/.test(line)),
          service.some(line => /^\s+command:\s*(\[\]|''|"")?$/.test(line)),
        ],
        [true, undefined, 'running', true, true],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0413 AC-36 (c5865-mounts): a mounts entry goes into the override file’s volumes of the service, not into the compose file, and is live in the container', async () => {
    const name = 'c5865-mounts';
    const volume = 'c5865-mount';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      configuration: {mounts: [`type=volume,source=${volume},target=/c-mount`]},
    });
    const composeFile = path.join(
      folder,
      '.devcontainer',
      'docker-compose.yml',
    );
    const written = readFileSync(composeFile, 'utf8');
    const window = await openedCompose(folder);
    try {
      const service = linesOfService(newestOverrideText(), 'app');
      const volumes = service.findIndex(line => line.trim() === 'volumes:');
      const mount = (await mountsOf(window.containerId)).find(
        each => each.Destination === '/c-mount',
      );
      deepStrictEqual(
        [
          volumes !== -1 &&
            service.slice(volumes + 1).some(line => line.includes(volume)),
          readFileSync(composeFile, 'utf8') === written,
          [mount?.Destination, mount?.Type, mount?.Name],
          await dockerRun(
            'exec',
            window.containerId,
            'sh',
            '-c',
            'echo c5865 > /c-mount/probe && cat /c-mount/probe',
          ),
        ],
        [
          true,
          true,
          ['/c-mount', 'volume', `${window.project}_${volume}`],
          'c5865',
        ],
      );
    } finally {
      await closeWindow(window.name);
      await removeComposeContainers();
      await dockerRun('volume', 'rm', '--force', `${window.project}_${volume}`);
    }
  });

  it('F-0413 AC-59 (c5865-no-workspace-mount): a service with no volume of its own and a configuration with no mounts or workspaceMount has no bind mount of the local workspace folder', async () => {
    const name = 'c5865-no-workspace-mount';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeTextOf(
        `["sh", "-c", "mkdir -p /workspaces/${name} && exec sleep infinity"]`,
        undefined,
      ),
    });
    const window = await openedCompose(folder);
    try {
      deepStrictEqual(
        (await mountsOf(window.containerId))
          .filter(
            mount =>
              mount.Type === 'bind' &&
              (mount.Source === folder ||
                mount.Source.startsWith(`${folder}${path.sep}`)),
          )
          .map(mount => mount.Source),
        [],
      );
    } finally {
      await closeWindow(window.name);
    }
  });
});
