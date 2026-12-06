/**
 * @fileoverview Where the main worktree of a Git worktree is in the container when the common dir is mounted: every
 * mount sits at its host path relative to the nearest folder that holds both the worktree and the main worktree, so a
 * path of the container maps to the host through that folder.
 */

import path from 'node:path';

/** A folder of the container and the folder of the host it stands for. */
export interface TreeMapping {
  container: string;
  host: string;
}

const GITDIR_LINE = /^gitdir:[ \t]*(.+?)[ \t]*$/m;

/**
 * The main worktree that the `.git` file of a worktree names, with its `gitdir:` line pointing into
 * `<main>/.git/worktrees/<name>`; nothing for any other file, or a common dir that is not a `.git` folder.
 */
export function mainWorktreeOf(
  dotGit: string,
  worktree: string,
): string | undefined {
  const line = GITDIR_LINE.exec(dotGit)?.[1];
  if (line === undefined) {
    return undefined;
  }
  const administrative = path.resolve(worktree, line);
  const worktrees = path.dirname(administrative);
  const commonDir = path.dirname(worktrees);
  return path.basename(worktrees) === 'worktrees' &&
    path.basename(commonDir) === '.git'
    ? path.dirname(commonDir)
    : undefined;
}

/** The nearest folder that holds both `first` and `second`, or the root when only that does. */
function nearestCommonFolder(first: string, second: string): string {
  let candidate = first;
  for (;;) {
    const relative = path.relative(candidate, second);
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`)) {
      return candidate;
    }
    candidate = path.dirname(candidate);
  }
}

/**
 * The folder of the container that stands for the nearest folder holding the worktree and its main worktree, given
 * `root`, the folder of the container that stands for the worktree; nothing when `root` does not end as the worktree's
 * place under that folder does.
 */
export function treeMappingOf(
  worktree: string,
  main: string,
  root: string,
): TreeMapping | undefined {
  const host = nearestCommonFolder(worktree, main);
  const inside = path.relative(host, worktree).split(path.sep).join('/');
  const tail = `/${inside}`;
  const trimmed = root.replace(/\/+$/, '');
  return inside !== '' && trimmed.endsWith(tail)
    ? {container: trimmed.slice(0, trimmed.length - tail.length) || '/', host}
    : undefined;
}
