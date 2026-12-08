/**
 * @fileoverview The head of a pull request as the checkout after the base clone needs it: which repository the head
 * branch lives in, read from GitHub's answer and again from a window's payload. Every name that reaches a git argument
 * or a git configuration key is checked here, since both the answer and the payload come from outside.
 */

import {recordOf} from '../json-record.ts';

/** The extension a pull-request clone always has in its dev container, whatever the configuration declares. */
export const PULL_REQUESTS_EXTENSION = 'GitHub.vscode-pull-request-github';

/** Where the head branch of a pull request is. */
export type PullRequestHead =
  /** A distinct fork: a second remote named after its owner's login. */
  | {kind: 'fork'; login: string; cloneUrl: string; branch: string}
  /** The base repository itself: the branch tracks `origin`. */
  | {kind: 'same'; branch: string}
  /** The head repository no longer exists: the clone stays on the base's default branch. */
  | {kind: 'missing'}
  /** GitHub's answer holds a head that can't be checked out safely, which the checkout reports as a failure. */
  | {kind: 'unusable'};

/** What the checkout after the base clone needs of a pull request. */
export interface PullRequestCheckout {
  /** The pull request's own number. */
  number: number;
  /** The base repository's owner and name, as GitHub spells them. */
  baseOwner: string;
  baseName: string;
  head: PullRequestHead;
}

/** An account login or a repository name: letters, digits, `-`, `.` and `_`, not starting with `-` or `.`. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** The address of a fork's clone: `https`, no credentials, no query, no space. */
const CLONE_URL = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?\/[^\s?#@]+$/;

/** A character a branch name may not hold: whitespace, `~^:?*[` or a backslash. */
const BRANCH_FORBIDDEN = /[\s~^:?*[\\]/;

/** Whether `text` holds a control character, which git refuses in a ref name. */
function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Whether `name` is an account login or a repository name that is safe in a remote's name and a configuration key. */
function validName(name: unknown): name is string {
  return typeof name === 'string' && NAME.test(name);
}

/** Whether `branch` is a branch name git accepts and that no option or configuration syntax can be made of. */
function validBranch(branch: unknown): branch is string {
  return (
    typeof branch === 'string' &&
    branch !== '' &&
    branch.length <= 255 &&
    !BRANCH_FORBIDDEN.test(branch) &&
    !hasControlCharacter(branch) &&
    !branch.startsWith('-') &&
    !branch.startsWith('/') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.') &&
    !branch.endsWith('.lock') &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.includes('@{') &&
    branch !== '@'
  );
}

/** The head `head` (the `head` member of GitHub's pull request) names, against the base repository `baseFullName`. */
export function headOf(head: unknown, baseFullName: string): PullRequestHead {
  const record = recordOf(head);
  const repository = recordOf(record?.repo);
  if (repository === undefined) {
    return {kind: 'missing'};
  }
  const branch = record?.ref;
  const owner = recordOf(repository.owner);
  const login = owner?.login;
  if (!validBranch(branch)) {
    return {kind: 'unusable'};
  }
  if (
    typeof repository.full_name === 'string' &&
    repository.full_name.toLowerCase() === baseFullName.toLowerCase()
  ) {
    return {kind: 'same', branch};
  }
  const cloneUrl = repository.clone_url;
  return validName(login) &&
    typeof cloneUrl === 'string' &&
    CLONE_URL.test(cloneUrl)
    ? {kind: 'fork', login, cloneUrl, branch}
    : {kind: 'unusable'};
}

/** The head of a payload's `pullRequest` member, or `undefined` when its shape or one of its names is wrong. */
function payloadHeadOf(value: unknown): PullRequestHead | undefined {
  const record = recordOf(value);
  if (record?.kind === 'missing' || record?.kind === 'unusable') {
    return {kind: record.kind};
  }
  if (record?.kind === 'same' && validBranch(record.branch)) {
    return {kind: 'same', branch: record.branch};
  }
  return record?.kind === 'fork' &&
    validName(record.login) &&
    typeof record.cloneUrl === 'string' &&
    CLONE_URL.test(record.cloneUrl) &&
    validBranch(record.branch)
    ? {
        kind: 'fork',
        login: record.login,
        cloneUrl: record.cloneUrl,
        branch: record.branch,
      }
    : undefined;
}

/** The checkout of a payload's `pullRequest` member, or `undefined` when it is wrong in any member. */
export function checkoutOfPayload(
  value: unknown,
): PullRequestCheckout | undefined {
  const record = recordOf(value);
  const head = payloadHeadOf(record?.head);
  return typeof record?.number === 'number' &&
    Number.isSafeInteger(record.number) &&
    record.number > 0 &&
    validName(record.baseOwner) &&
    validName(record.baseName) &&
    head !== undefined
    ? {
        number: record.number,
        baseOwner: record.baseOwner,
        baseName: record.baseName,
        head,
      }
    : undefined;
}

/**
 * The value of `branch.<head>.github-pr-owner-number`: the base repository and the pull request's segment as typed
 * (`1abc` of `/pull/1abc`), which the product never reads as a number.
 */
export function ownerNumberOf(
  checkout: PullRequestCheckout,
  segment: string,
): string {
  return `${checkout.baseOwner}#${checkout.baseName}#${segment}`;
}
