/**
 * @fileoverview The control manifest the run gives the dev container CLI. The CLI reads `control-manifest.json` from
 * its cache folder while the file is less than five minutes old, and fetches the published manifest otherwise: a
 * failed fetch hands back the stale cache and refreshes its age, and a successful one overwrites the file with what
 * it fetched. The folder is `<temporary folder>/devcontainercli-<user name>` on Linux and
 * `<temporary folder>/devcontainercli` elsewhere [devcontainers-cli]: the product passes the CLI no `--cache-folder`,
 * and the harness sets no temporary folder for the editor, so the folder is this process's own (measured: a run's
 * `devcontainer up` left its fetched manifest there). A runner that reaches containers.dev overwrites a stale seed at
 * its first stale read, so the rows that build with Features seed before each row, and the CLI reads the run's
 * manifest wherever it runs.
 */

import {mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {controlManifestText} from '../../../tools/acceptance-control-manifest.ts';
import {variable} from './harness.ts';

/** The name of the manifest in the CLI's cache folder. */
const MANIFEST_FILE = 'control-manifest.json';

/** The folder the CLI keeps its cache in, and so the manifest it reads first. The user name joins the name on Linux alone. */
function cliCacheFolder(): string {
  const name =
    os.platform() === 'linux'
      ? `devcontainercli-${os.userInfo().username}`
      : 'devcontainercli';
  return path.join(os.tmpdir(), name);
}

/** The cached manifest's file. */
export function cachedManifestFile(): string {
  return path.join(cliCacheFolder(), MANIFEST_FILE);
}

/** Writes the run's manifest, fresh, where the CLI reads its cached one. */
export async function seedControlManifest(): Promise<void> {
  await mkdir(cliCacheFolder(), {recursive: true});
  await writeFile(
    cachedManifestFile(),
    controlManifestText(variable('HARNESS_TEMPLATE_REGISTRY')),
  );
}

/** Removes the CLI's cached manifest, so that its next run fetches one. */
export async function removeControlManifest(): Promise<void> {
  await rm(cachedManifestFile(), {force: true});
}
