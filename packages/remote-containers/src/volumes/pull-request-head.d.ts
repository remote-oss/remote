/**
 * @fileoverview The head of a pull request as the checkout after the base clone needs it: which repository the head
 * branch lives in, read from GitHub's answer and again from a window's payload. Every name that reaches a git argument
 * or a git configuration key is checked here, since both the answer and the payload come from outside.
 */
/** The extension a pull-request clone always has in its dev container, whatever the configuration declares. */
export declare const PULL_REQUESTS_EXTENSION = "GitHub.vscode-pull-request-github";
/** Where the head branch of a pull request is. */
export type PullRequestHead = 
/** A distinct fork: a second remote named after its owner's login. */
{
    kind: 'fork';
    login: string;
    cloneUrl: string;
    branch: string;
}
/** The base repository itself: the branch tracks `origin`. */
 | {
    kind: 'same';
    branch: string;
}
/** The head repository no longer exists: the clone stays on the base's default branch. */
 | {
    kind: 'missing';
}
/** GitHub's answer holds a head that can't be checked out safely, which the checkout reports as a failure. */
 | {
    kind: 'unusable';
};
/** What the checkout after the base clone needs of a pull request. */
export interface PullRequestCheckout {
    /** The pull request's own number. */
    number: number;
    /** The base repository's owner and name, as GitHub spells them. */
    baseOwner: string;
    baseName: string;
    head: PullRequestHead;
}
/** The head `head` (the `head` member of GitHub's pull request) names, against the base repository `baseFullName`. */
export declare function headOf(head: unknown, baseFullName: string): PullRequestHead;
/** The checkout of a payload's `pullRequest` member, or `undefined` when it is wrong in any member. */
export declare function checkoutOfPayload(value: unknown): PullRequestCheckout | undefined;
/**
 * The value of `branch.<head>.github-pr-owner-number`: the base repository and the pull request's segment as typed
 * (`1abc` of `/pull/1abc`), which the product never reads as a number.
 */
export declare function ownerNumberOf(checkout: PullRequestCheckout, segment: string): string;
