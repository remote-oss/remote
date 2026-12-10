/**
 * @fileoverview The first check of a connect: the editor's commit. A build from sources has none, and no server can be
 * chosen for it, so the connect ends before any distribution starts and before any probe or download.
 */

import {refusesDevelopmentBuild} from '../activation/development-build.ts';
import {RUNNING_FROM_DEV_UNSUPPORTED} from '../strings.ts';

/** What the check decides: the commit the connect goes on with, or the refusal and its text (STR:S041). */
export type DevelopmentBuildCheck =
  | {kind: 'commit'; commit: string}
  | {kind: 'refused'; stringId: 'S041'; text: string};

/** The commit of the editor, trimmed; a commit that is absent, empty or only white space is refused with STR:S041. */
export function developmentBuildCheck(
  appCommit: string | undefined,
): DevelopmentBuildCheck {
  const commit = appCommit?.trim();
  return commit !== undefined && !refusesDevelopmentBuild(commit)
    ? {kind: 'commit', commit}
    : {kind: 'refused', stringId: 'S041', text: RUNNING_FROM_DEV_UNSUPPORTED};
}
