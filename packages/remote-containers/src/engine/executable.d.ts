/** The program a check spawns, or the news that the written value names none. */
export type Executable = {
    kind: 'spawn';
    file: string;
    written: string;
} | {
    kind: 'notFound';
    written: string;
};
/** What a window says of its folder: the first one, and whether the window is trusted. */
export interface WindowFolder {
    folder: string | undefined;
    trusted: boolean;
}
/**
 * The base a relative `dev.containers.dockerPath` is resolved against: the window's first folder only once the window
 * is trusted, none before, since a relative value is a file of the folder and nothing of an untrusted folder runs.
 */
export declare function engineBaseOf(window: WindowFolder): string | undefined;
/**
 * The program that `dev.containers.dockerPath` names. The value is literal: nothing is expanded or split, and no
 * shell reads it. An absolute or bare name is spawned as written (a bare name is searched for on the PATH by the
 * spawn). A relative one is resolved against `base` by the rules of the host that holds it, so a Windows folder takes
 * `\` as well as `/`, and a POSIX folder, a WSL one in a Windows UI included, only `/`. With no `base`, a value that
 * is relative by the rules of the host on `platform`, where the program would run, has no program. An empty or absent
 * value names `defaultProgram`.
 */
export declare function executableOf(value: unknown, base: string | undefined, platform: string, defaultProgram?: string): Executable;
