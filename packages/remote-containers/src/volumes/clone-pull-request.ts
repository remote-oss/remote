/**
 * @fileoverview Clone GitHub Pull Request in Container Volume, before the reload (steps 2 to 7 of the feature): the trust
 * confirmation shared with Clone Repository in Container Volume, the engine check, the input box, the lookup, and the
 * reload of the same window into the volume payload. Nothing here creates a Docker object, and every way the command
 * ends before the reload leaves the window as it was.
 */

import type {Logger} from 'lib-log';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import {
  type CloneTrustPorts,
  cloneConsented,
  uniqueVolumeTargetOf,
  volumeWindowUriOf,
} from './clone-command.ts';
import {cloneSourceOf} from './clone-source.ts';
import {
  lookupPullRequest,
  type PullRequestLookupPorts,
} from './pull-request-lookup.ts';
import {pullRequestTextOf} from './pull-request-url.ts';

/** What the command needs of the editor and the engine. */
export interface PullRequestCommandPorts {
  /** Where the base repository is cloned from: GitHub's address, or the harness's own. */
  cloneBase: string;
  trust: CloneTrustPorts;
  /** The engine check, which shows its own dialog when the engine isn't ready. */
  engineReady(): Promise<boolean>;
  /**
   * The input box: no title and no items, S422 as its placeholder, S164 as its message while the text passes the live
   * check and S213 while it doesn't, and Enter a no-op while it doesn't. The text entered, or nothing when it was closed.
   */
  askUrl(): Promise<string | undefined>;
  /** The modal that says `text`, as typed, is no pull request URL (S212, with its one "OK"). */
  invalidUrl(text: string): Promise<void>;
  /** The modal that says the head repository can't be read (S051, with its one "OK"). */
  headInaccessible(): Promise<void>;
  lookup: PullRequestLookupPorts;
  /** The repository the window's own volume was cloned from, when the window is a volume workspace. */
  currentRepository(): string | undefined;
  /** The engine the window is pinned to, which the payload carries. */
  engine(): PinnedEngine;
  /** Reloads this window on `uri`; core asks to save an untitled workspace first, and its Cancel drops the clone. */
  reload(uri: string): Promise<void>;
  logger: Logger;
}

/**
 * Runs the command once, up to the reload. A declined GitHub sign-in rejects, which the editor shows as the command's
 * own failure.
 */
export async function clonePullRequestInUniqueVolume(
  ports: PullRequestCommandPorts,
  cancellation: AbortSignal,
): Promise<void> {
  if (!(await cloneConsented(ports.trust)) || !(await ports.engineReady())) {
    return;
  }
  const text = await ports.askUrl();
  if (text === undefined) {
    return;
  }
  const named = pullRequestTextOf(text);
  const base =
    named === undefined
      ? undefined
      : cloneSourceOf(
          `${ports.cloneBase}/${named.owner}/${named.repository}`,
          'link',
        );
  if (named === undefined || base === undefined || 'refused' in base) {
    ports.logger.info('the text is no pull request address');
    await ports.invalidUrl(text);
    return;
  }
  if (ports.currentRepository() === named.typed) {
    ports.logger.info('the window is the clone of this pull request already');
    return;
  }
  const found = await lookupPullRequest(
    ports.lookup,
    {owner: named.owner, name: named.repository},
    named.segment,
    cancellation,
  );
  if (found.kind === 'headInaccessible') {
    await ports.headInaccessible();
    return;
  }
  if (found.kind === 'notFound') {
    ports.logger.info('the pull request was not found, signed in or not');
    await ports.invalidUrl(text);
    return;
  }
  const target = uniqueVolumeTargetOf(
    {
      ...base,
      repositoryPath: named.typed,
      pullRequestId: named.segment,
      pullRequestCheckout: found.pullRequest,
    },
    ports.engine(),
  );
  await ports.reload(volumeWindowUriOf(target));
}
