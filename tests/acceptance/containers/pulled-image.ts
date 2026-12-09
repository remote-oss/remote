/**
 * @fileoverview The image the rows that need one not yet local open: a small public image, read through a mirror that
 * hosted runners are not limited on, so the CLI reads its details without pulling it.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * The image the pull row opens: a small public image, pinned by the digest of its index (Node 22 on Alpine 3.22, which
 * holds the libstdc++ the editor's server needs), in the form `repository@digest`: the CLI cannot parse a tag together
 * with a digest and then pulls during its read. It is Docker Hub's, read through Google's mirror of it, which hosted
 * runners are not limited on (an anonymous read of Docker Hub itself answers 429 from a shared runner address, and the CLI
 * then pulls during its read). The mirror gives the CLI the image's details without a pull, so the pull is the one inside
 * Starting container that F-0408 AC-15 describes; an image of the run's own registry is read by a pull during the
 * configuration read instead (`reading-2408-pull-registry`).
 */
const PULLED_REGISTRY = 'mirror.gcr.io';
const PULLED_REPOSITORY = 'library/node';
const PULLED_DIGEST =
  'sha256:cd7807368cf24826297cbad5dca1a44972ccfd770647db52a8c7589eb4599ac8';
/** The image, as the rows give it to the configuration. */
export const PULLED_IMAGE = `${PULLED_REGISTRY}/${PULLED_REPOSITORY}@${PULLED_DIGEST}`;

/** How long a read of the registry may take before the row gives up, in milliseconds. */
const REGISTRY_MILLISECONDS = 30_000;

/**
 * Reads the image's manifest from the registry the way the CLI does, anonymously, and gives the status it answered:
 * when it refuses, the CLI cannot read the details either and pulls during its read, so the row names that cause
 * instead of a misplaced pull. A registry that does not answer within `REGISTRY_MILLISECONDS`, or a network error,
 * fails the row naming the registry.
 */
async function registryManifestStatus(): Promise<number> {
  const address = `https://${PULLED_REGISTRY}/v2/${PULLED_REPOSITORY}/manifests/${PULLED_DIGEST}`;
  try {
    const answer = await fetch(address, {
      method: 'HEAD',
      headers: {
        Accept:
          'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
      },
      signal: AbortSignal.timeout(REGISTRY_MILLISECONDS),
    });
    return answer.status;
  } catch (caught) {
    throw new Error(
      `${PULLED_REGISTRY} could not be reached for ${address} (${String(caught)}; cause: ${String((caught as {cause?: unknown}).cause)}), so the row cannot tell whether the CLI reads ${PULLED_IMAGE}'s details without a pull`,
      {cause: caught},
    );
  }
}

/** Removes the image from the engine, as the rows that need it absent begin and end. */
export async function removePulledImage(): Promise<void> {
  await execFileAsync('docker', ['image', 'rm', '--force', PULLED_IMAGE]).catch(
    () => undefined,
  );
}

/** Whether the engine holds the image. */
export async function pulledImageIsLocal(): Promise<boolean> {
  return execFileAsync('docker', ['image', 'inspect', PULLED_IMAGE]).then(
    () => true,
    () => false,
  );
}

/**
 * Removes the image from the engine and fails, naming the cause, when the registry cannot give the CLI its details, which
 * the CLI then pulls during its read.
 */
export async function absentPulledImage(): Promise<void> {
  await removePulledImage();
  const registryStatus = await registryManifestStatus();
  if (registryStatus !== 200) {
    throw new Error(
      `${PULLED_REGISTRY} answered ${String(registryStatus)} to the anonymous read of ${PULLED_IMAGE}'s manifest, so the CLI cannot read its details and pulls during the read`,
    );
  }
}
