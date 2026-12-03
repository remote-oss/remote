/**
 * @fileoverview Whether the process that started the CLI has ended, which is when the CLI ends itself with its build:
 * a window that closes ends its extension host without telling the extension.
 */

/**
 * Whether the process `startedBy` that started the CLI has ended. On POSIX an ended parent's children are given to
 * another process, so the CLI's `parent` changes. Windows keeps a process's parent id when the parent ends, so there
 * the CLI asks whether that process still `runs`.
 */
export function parentEnded(
  posix: boolean,
  startedBy: number,
  parent: number,
  runs: (processId: number) => boolean,
): boolean {
  return posix ? parent !== startedBy : !runs(startedBy);
}

/**
 * Whether `processId` runs: a signal 0 reaches it, or the system refuses it as another user's process, which still
 * runs.
 */
export function processRuns(
  processId: number,
  signal: (processId: number, signal: 0) => unknown = (target, probe) =>
    process.kill(target, probe),
): boolean {
  try {
    signal(processId, 0);
    return true;
  } catch (caught) {
    return (caught as {code?: unknown} | null)?.code === 'EPERM';
  }
}
