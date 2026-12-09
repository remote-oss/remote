/**
 * @fileoverview The paths of one host's file system, as a folder's own platform writes them: a local folder in a
 * Windows UI is a Windows path, joined with `\`, named by its last segment after either separator and compared without
 * regard to case or separator; every other folder, a Linux or macOS UI's own and any folder in a container or on a
 * remote host, is a POSIX path, joined and named at `/` and compared exactly.
 */
/** How a host's paths are joined, named and compared. */
export interface HostPath {
    /** The parts joined with the host's separator and normalised as the host does. */
    join(...parts: string[]): string;
    /** The folder that holds `value`, as the host writes it; `value` itself at the root. */
    dirname(value: string): string;
    /** The last segment of `value` with its trailing separators dropped; the value when nothing is left (BR-3). */
    nameOf(value: string): string;
    /** Whether `left` and `right` name the same place on the host. */
    equal(left: string, right: string): boolean;
    /** Whether `value` holds a separator of the host. */
    holdsSeparator(value: string): boolean;
    /** Whether `value` is absolute by the host's rule. */
    isAbsolute(value: string): boolean;
    /** `relative` resolved against the absolute `base`, as the host resolves it. */
    resolve(base: string, relative: string): string;
}
/** The paths of a Windows host. */
export declare const WINDOWS_PATHS: HostPath;
/** The paths of a POSIX host. */
export declare const POSIX_PATHS: HostPath;
/** The paths of the UI's own host, for the platform the editor's UI runs on. */
export declare function hostPathOf(platform: string): HostPath;
/**
 * The paths of the host that holds `folder`, told by its form: a drive-letter or UNC folder is a Windows UI's local one,
 * and any other, which starts with `/`, is a POSIX host's.
 */
export declare function hostPathOfFolder(folder: string): HostPath;
