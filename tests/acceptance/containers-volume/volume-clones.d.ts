/**
 * @fileoverview What the clone rows read of the engine: the volumes and containers of a repository's clone, and their
 * removal.
 */
import { CLONE_WARNING, type StartedClone } from '../windows/clone-start.ts';
export { CLONE_WARNING, type StartedClone };
/** The repository the rows clone: public, with a `.devcontainer/devcontainer.json`. */
export declare const REPOSITORY = "https://github.com/microsoft/vscode-remote-try-node";
/** The repository's own name: the folder under `/workspaces`, and the window's. */
export declare const FOLDER = "vscode-remote-try-node";
/** The lines `docker` prints for `argv`, without empty ones. */
export declare function dockerLines(...argv: string[]): Promise<string[]>;
/** The volumes of the clone of `repository`, as `<name> <unique label>` lines. */
export declare function clonedVolumes(repository: string): Promise<string[]>;
/** The containers, in any state, that carry `label`, as their ids. */
export declare function containersWith(label: string): Promise<string[]>;
/**
 * Removes what a clone of `repository` left: every container, in any state, that mounts one of its volumes or carries
 * one as its recovery label (its dev containers, its recovery container and any stopped one a row made with that
 * label), then its volumes.
 */
export declare function removeClone(repository: string): Promise<void>;
/** Whether the profile's global state already holds the clone warning's Got It record. */
export declare function cloneWarningGiven(): Promise<boolean>;
/**
 * Runs the command in a new memory-folder window with `source` typed into its pick, giving the warning its Got It when
 * it shows (the first time in the profile). It gives the window, and the mark of its quick inputs taken with the pick open.
 */
export declare function startClone(source: string): Promise<StartedClone>;
/** The bootstrap containers, in any state, by the image they run. */
export declare function bootstrapContainers(): Promise<string[]>;
/** The name of the one volume the clone of `repository` made. */
export declare function volumeOf(repository: string): Promise<string>;
