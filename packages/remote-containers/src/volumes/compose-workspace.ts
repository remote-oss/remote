/**
 * @fileoverview The workspace of a clone in a volume for a Compose configuration: the CLI takes a Compose service's
 * workspace from no `workspaceMount`, so the volume goes to the service as a mount of the generated override.
 */

import type {VolumeWorkspace} from '../cli/override-pre-pass.ts';
import {
  isComposeConfiguration,
  parseConfiguration,
} from '../config/configuration-text.ts';

/**
 * The `--mount` of `up` for the configuration `configText` of a clone: for a Compose configuration the volume at the
 * workspace, as a volume of the host and not of the project; none for any other, whose `workspaceMount` the rewrite
 * sets.
 */
export function composeWorkspaceMountOf(
  configText: string,
  workspace: VolumeWorkspace,
): string | undefined {
  const configuration = parseConfiguration(configText);
  return configuration !== undefined && isComposeConfiguration(configuration)
    ? `${workspace.workspaceMount},external=true`
    : undefined;
}
