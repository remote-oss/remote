/**
 * @fileoverview What a call of Open Folder in Container may pass: a folder as an editor URI or as an object with a
 * `path`, and options that choose the window and the recent entry, either in a second argument or merged into that
 * object. Pure.
 */

/** A folder named by the call. */
interface NamedFolder {
  scheme: string;
  fsPath: string;
}

/** What the call asked of the window the folder opens in and of the recent entries. */
interface FolderOptions {
  /** The window the container opens in: this one wins over a new one when both are asked. */
  target: 'current' | 'new';
  noRecentEntry: boolean;
}

/** The folder the call names, if any, and its options. */
export interface FolderArguments {
  folder: NamedFolder | undefined;
  options: FolderOptions;
}

/** Whether a value is an object whose properties can be read. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The folder an argument names: an editor URI by its scheme and file system path, or an object by its `path` on this machine. */
function folderOf(argument: Record<string, unknown>): NamedFolder | undefined {
  const {scheme, fsPath, path} = argument;
  if (typeof scheme === 'string' && typeof fsPath === 'string') {
    return {scheme, fsPath};
  }
  return typeof path === 'string' && typeof scheme !== 'string'
    ? {scheme: 'file', fsPath: path}
    : undefined;
}

/** Reads the arguments of a call: the folder, and the options of its second argument or of its merged object. */
export function folderArgumentsOf(
  first: unknown,
  second: unknown,
): FolderArguments {
  const named = isRecord(first) ? folderOf(first) : undefined;
  const merged = named !== undefined && !('scheme' in (first as object));
  const sources = [second, merged ? first : undefined].filter(isRecord);
  function asked(option: string): boolean {
    return sources.some(source => source[option] === true);
  }
  return {
    folder: named,
    options: {
      target:
        asked('forceNewWindow') && !asked('forceReuseWindow')
          ? 'new'
          : 'current',
      noRecentEntry: asked('noRecentEntry'),
    },
  };
}
