/**
 * @fileoverview What the rows of F-0419 AC-38 read of the `vscode` volume on two Docker engines: the default one of the run,
 * which must gain none, and the one a dev container is made on.
 */

import {dockerWith, ownEngineDocker} from './engine-fixture.ts';

/** The creation time of the `vscode` volume on the run's own engine, whatever context is current, or `absent`. */
export function localVolumeCreation(): Promise<string> {
  return ownEngineDocker(
    'volume',
    'inspect',
    '--format',
    '{{.CreatedAt}}',
    'vscode',
  ).catch(() => 'absent');
}

/** Whether the `vscode` volume exists on the engine `docker` reaches. */
export function vscodeVolumeOn(
  docker: (...argv: string[]) => Promise<string>,
): Promise<boolean> {
  return docker('volume', 'inspect', 'vscode').then(
    () => true,
    () => false,
  );
}

/** The name of the volume that the dev container of `folder`, on the engine `client` reaches, mounts at /vscode. */
export async function vscodeMountOf(
  client: Readonly<Record<string, string>>,
  folder: string,
): Promise<string> {
  const [found = ''] = (
    await dockerWith(
      client,
      'ps',
      '-aq',
      '--filter',
      `label=devcontainer.local_folder=${folder}`,
    )
  ).split('\n');
  if (found === '') {
    return 'no container';
  }
  const mounts = JSON.parse(
    await dockerWith(client, 'inspect', '--format', '{{json .Mounts}}', found),
  ) as Array<{Destination: string; Name?: string}>;
  return (
    mounts.find(each => each.Destination === '/vscode')?.Name ?? 'no mount'
  );
}

/**
 * Removes the containers that mount the `vscode` volume on the engine `docker` reaches, those that also match `filters`,
 * and then the volume itself, which stays when something else mounts it.
 */
export async function freeVscodeVolume(
  docker: (...argv: string[]) => Promise<string>,
  ...filters: string[]
): Promise<void> {
  const mounting = (
    await docker(
      'ps',
      '-aq',
      '--filter',
      'volume=vscode',
      ...filters.flatMap(filter => ['--filter', filter]),
    ).catch(() => '')
  )
    .split('\n')
    .filter(line => line !== '');
  if (mounting.length > 0) {
    await docker('rm', '-f', ...mounting).catch(() => undefined);
  }
  await docker('volume', 'rm', 'vscode').catch(() => undefined);
}
