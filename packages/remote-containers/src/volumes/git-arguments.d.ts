/**
 * @fileoverview The argument lists of the git calls a clone makes, the only way a source reaches git: the source is
 * one element after `--`, never inside a shell string, and a source from a link may only use the allowed protocols.
 */
import { type CloneOrigin, type CloneSource } from './clone-source.ts';
/**
 * The option that keeps the path of `url` in the credential requests of a git call that reaches it, so the host's git
 * matches its URL-scoped sections as its own clone would; none for a URL that is not http(s), or that holds an `=` or
 * a line break, since git splits a `-c` option at its first `=`.
 */
export declare function pathKeptOptions(url: string): string[];
/** The access pre-check on the host: `git ls-remote` of the repository part, its refs only. */
export declare function lsRemoteArguments(source: CloneSource, origin: CloneOrigin): string[];
/** What the clone in the bootstrap takes of a source. */
export type CloneRequest = Pick<CloneSource, 'urlToClone' | 'ref' | 'commit' | 'pullRequestCheckout' | 'pullRequestId'>;
/**
 * How a git call that reaches the network gets the host's credentials: the variables of the relay it asks, and the
 * `-c` options that name the helper, so that nothing is written to a Git file of the bootstrap container.
 */
export interface CloneRelay {
    environment: Readonly<Record<string, string>>;
    helperArguments: readonly string[];
}
/** The shallow clone into `folder`, with every branch's tip; a branch or tag ref is cloned as it, a commit later. */
export declare function cloneArguments(container: string, request: CloneRequest, origin: CloneOrigin, folder: string, relay?: CloneRelay): string[];
/** The fetch of a commit's SHA into the clone at `folder`. */
export declare function commitFetchArguments(container: string, remoteUrl: string, commitSha: string, origin: CloneOrigin, folder: string, relay?: CloneRelay): string[];
/** The checkout of a fetched commit, as a detached HEAD. */
export declare function commitCheckoutArguments(container: string, commitSha: string, folder: string): string[];
/** The addition of the remote `login` at `cloneUrl` to the clone at `folder`. */
export declare function remoteAddArguments(container: string, login: string, cloneUrl: string, folder: string): string[];
/** The fetch of the branch `branch` of the remote `login` into its remote-tracking ref, in the clone at `folder`. */
export declare function headFetchArguments(container: string, origin: CloneOrigin, login: string, branch: string, folder: string): string[];
/** The local branch `branch`, made to track `remote`'s and checked out, in the clone at `folder`. */
export declare function headCheckoutArguments(container: string, remote: string, branch: string, folder: string): string[];
/** The setting of the local git configuration `key` to `value` in the clone at `folder`. */
export declare function configSetArguments(container: string, key: string, value: string, folder: string): string[];
/**
 * The fetch of the whole history and every tag into the shallow clone at `folder`, whose owner is not the user git runs
 * as on a reused volume, and which reports its progress so that a stall can be told from a long fetch.
 */
export declare function deepenArguments(container: string, remoteUrl: string, origin: CloneOrigin, folder: string, relay?: CloneRelay): string[];
