/**
 * @fileoverview The payload of a dev-container authority whose workspace is a Docker volume: the clone request
 * carried through the window's reload, as the lowercase hex of a JSON text, and its reading back. The member names are
 * those the volume flows have always written, so an Open Recent entry of an earlier session still reads.
 */
import type { PinnedEngine } from '../engine/effective-engine.ts';
import { type PullRequestCheckout } from './pull-request-head.ts';
/** The marker that stands for a unique volume, named from its source when the clone runs. */
export declare const UNIQUE_VOLUME = "__UNIQUE__";
/** What a volume workspace's window was opened for. */
export interface DevContainerVolume extends PinnedEngine {
    kind: 'volume';
    /** The source as typed or resolved; empty for a volume opened only to be explored. */
    repositoryPath: string;
    /** The volume's name, or `UNIQUE_VOLUME`. */
    volumeName: string;
    /** The folder under `/workspaces` the window opens. */
    folder: string;
    /** What to clone; absent for a volume opened only to be explored. */
    cloneInfo?: {
        urlToClone: string;
        ref?: string;
        pullRequestId?: string;
        pullRequest?: PullRequestCheckout;
    };
    /**
     * The file of the host, under a root of the user's `repositoryConfigurationPaths`, that the clone builds from when the
     * repository holds no configuration of its own. Found when the command runs, so a reload builds from the same file.
     */
    externalConfiguration?: string;
    /** Whether the window explores the volume instead of opening a dev container in it. */
    inspectVolume: boolean;
    /** Whether the window is the recovery container of the volume, which edits the configuration and never clones or builds. */
    recovery?: true;
}
/** The payload of a volume target: its JSON text, members in a fixed order, as lowercase hex. */
export declare function volumePayloadOf(target: DevContainerVolume): string;
/** The volume target a payload names, or none when it names something else or has the wrong shape. */
export declare function volumeTargetOf(payload: string): DevContainerVolume | undefined;
/** Whether the window of `authority` explores a volume, which has no host folder to reopen. */
export declare function windowExplores(authority: string | undefined): boolean;
