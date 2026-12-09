/**
 * @fileoverview What a repository source names before anything is cloned: the text the user typed or a link gave, as
 * the clone and the volume's name read it, or why it is refused. Nothing here runs git; a refused source never reaches
 * it, and the only way to git's argument list is a source this module accepted.
 */
import type { PullRequestCheckout } from './pull-request-head.ts';
import { type DevContainerVolume } from './volume-payload.ts';
/** Where a source came from: the user's own input, or a link or a table of the extension's. */
export type CloneOrigin = 'typed' | 'link';
/** A source the clone may take. */
export interface CloneSource {
    /** The source as typed or resolved: trimmed, a GitHub shorthand expanded; the digest of the volume name is over it. */
    repositoryPath: string;
    /** What git clones: the repository part, without a GitHub `/tree/`, `/commit/` or `/pull/` part. */
    urlToClone: string;
    /** The branch or tag of a `/tree/` URL, slashes kept, or the full SHA of a `/commit/` URL. */
    ref?: string;
    /** Set when the ref is a `/commit/` URL's SHA, which is checked out after the clone instead of cloned as a branch. */
    commit?: true;
    /** The number of a GitHub `/pull/` URL. */
    pullRequest?: number;
    /**
     * The segment after `pull/` of a pull request cloned by its own command, as typed: it is in the volume's name and in its
     * `pullRequestId` label, and the product never reads it as a number.
     */
    pullRequestId?: string;
    /** Where the head branch of that pull request is, for the checkout after the clone. */
    pullRequestCheckout?: PullRequestCheckout;
    /** The repository's own name: the folder under `/workspaces`, and the first part of the volume's name. */
    repositoryName: string;
}
/** Why a source is refused before any git or Docker step. */
export type SourceRefusal = 
/** Nothing is left once the whitespace around it is removed. */
'empty'
/** It starts with `-`, or its host or its ref does, so git or ssh would read it as an option. */
 | 'option'
/** It holds a control character (a line break, a tab, NUL), which git's configuration and ssh read specially. */
 | 'control'
/** Its repository name is empty, `.` or `..`, which can't be the folder under `/workspaces`. */
 | 'folder'
/** It names a transport git runs a program for (`ext::`, `fd::`), or, from a link, `file://`. */
 | 'protocol'
/** From a link, it names neither an allowed protocol nor the scp-style `user@host:path`. */
 | 'notAllowed';
/** The protocols `git` clones by, in `protocol.allow`'s form, for a source from a link. */
export declare const LINK_PROTOCOL_ALLOW: readonly string[];
/**
 * The source `input` names, or why it is refused. Whitespace around it is removed first; a GitHub shorthand becomes
 * its `https://github.com/` URL; an `http(s)` URL loses its user and password, while `ssh://` and the scp form keep
 * their user; a GitHub URL's `/tree/`, `/commit/` or `/pull/` part is read off it; any other text
 * is used as typed. A local path is a source only when the user typed it.
 */
export declare function cloneSourceOf(input: string, origin: CloneOrigin): CloneSource | {
    refused: SourceRefusal;
};
/**
 * The source the clone of `target` reads: a pull request's base repository, cloned from the address its payload
 * carries as a link, which the typed text of the window's authority keeps for the label and the digest; any other
 * target's own text, read as `origin`.
 */
export declare function sourceOfTarget(target: DevContainerVolume, origin: CloneOrigin): CloneSource | {
    refused: SourceRefusal;
};
