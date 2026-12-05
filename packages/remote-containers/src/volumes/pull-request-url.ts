/**
 * @fileoverview The text a pull request is cloned from (BR-1): the live shape check of the input box, which
 * contacts nothing, and the reading of the typed text on Enter into the repository and the segment after `pull`, which
 * is kept as typed and goes to the lookup unchanged.
 */

/** The live rule: an optional `https://`, the host `github.com`, and a non-empty owner and repository, in any letter case. */
const LIVE_SHAPE = /^(?:https:\/\/)?github\.com\/[^/]+\/[^/]+/i;

/** The submit rule: the live rule's text continuing `/pull/<segment>`, the segment up to the next `/`. */
const PULL_REQUEST_SHAPE =
  /^(?:https:\/\/)?github\.com\/([^/]+)\/([^/]+)\/pull\/([^/]+)/i;

/** The pull request a typed text names. */
export interface PullRequestText {
  /** The text as typed, trimmed: the volume's `vsch.local.repository` label, and what its digest is over. */
  typed: string;
  owner: string;
  repository: string;
  /** What follows `pull/` up to the next `/`, as typed: not required to be a number. */
  segment: string;
  /** The base repository's address, which git clones. */
  urlToClone: string;
}

/** Whether `text` passes the live check of the input box; none of the text is trimmed. */
export function passesLiveShape(text: string): boolean {
  return LIVE_SHAPE.test(text);
}

/** The pull request `text` names, or undefined when its path doesn't continue `/<owner>/<repo>/pull/<something>`. */
export function pullRequestTextOf(text: string): PullRequestText | undefined {
  const typed = text.trim();
  const match = PULL_REQUEST_SHAPE.exec(typed);
  if (match === null) {
    return undefined;
  }
  const [, owner, repository, segment] = match as unknown as [
    string,
    string,
    string,
    string,
  ];
  return {
    typed,
    owner,
    repository,
    segment,
    urlToClone: `https://github.com/${owner}/${repository}`,
  };
}
