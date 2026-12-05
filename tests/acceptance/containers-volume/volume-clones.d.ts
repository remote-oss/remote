/**
 * @fileoverview What the clone rows read of the engine: the volumes and containers of a repository's clone, and their
 * removal.
 */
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
/** The text of the clone warning, which shows once in the profile. */
export declare const CLONE_WARNING = "Cloning a repository in a Dev Container may execute arbitrary code.";
/**
 * Runs the command in a new memory-folder window with `source` typed into its pick, giving the warning its Got It when
 * it shows (the first time in the profile).
 */
export declare function startClone(source: string): Promise<void>;
/** Runs the command in the open window `local`, as `startClone` does in a window of its own. */
export declare function startCloneIn(local: string, source: string): Promise<void>;
/** The bootstrap containers, in any state, by the image they run. */
export declare function bootstrapContainers(): Promise<string[]>;
