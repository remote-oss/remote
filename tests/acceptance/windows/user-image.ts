/**
 * @fileoverview The image with a non-root `vscode` user that rows build to make the UID update of a container run, and
 * the ids of the runner's account it is built on.
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {docker} from './compose-support.ts';
import {runLabelArguments, variable} from './harness.ts';

/** The user id of the runner's account, which the CLI syncs an account to; a host without one (Windows) gives the id of the run's image's own `node` account, so no fixture uses an id that cannot exist. */
export const HOST_UID = process.getuid?.() ?? 1000;

/** The group id of the runner's account, with the same fallback as `HOST_UID`. */
export const HOST_GID = process.getgid?.() ?? 1000;

/** Builds an image from the run's with the Dockerfile lines `lines` after its `FROM`, tagged with `label` and the run's id; gives the tag. */
export async function imageBuiltFrom(
  label: string,
  lines: readonly string[],
): Promise<string> {
  const context = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [`FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`, ...lines, ''].join('\n'),
  );
  const imageTag = `${label}:${variable('HARNESS_RUN_ID')}`;
  await docker('build', '--tag', imageTag, ...runLabelArguments(), context);
  return imageTag;
}

/** The line that adds a non-root `vscode` user on the runner's ids; the run's own `node` user may hold that UID, so it goes, and the UID update of a container then changes nothing. */
export const VSCODE_USER_LINE = `RUN (deluser node || true) && adduser -D -u ${String(HOST_UID)} vscode`;

/** The line whose metadata label names `vscode` as the remote user. */
export const VSCODE_METADATA_LINE = `LABEL devcontainer.metadata='[{"remoteUser":"vscode"}]'`;

/** Builds an image from the run's with a non-root `vscode` user named by its metadata label, and a label of its own; gives its tag. */
export function imageWithUser(label: string): Promise<string> {
  return imageBuiltFrom(label, [
    VSCODE_USER_LINE,
    'LABEL c71.base="present"',
    'LABEL version="c71-base"',
    VSCODE_METADATA_LINE,
  ]);
}
