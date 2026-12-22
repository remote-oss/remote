/**
 * What `search`, a `pgrep` on the host, printed: its output when it found processes, and none when it exited with status 1
 * and wrote nothing to stderr, which is how `pgrep` says that nothing matches. Any other failure (the container gone,
 * the SSH connection down, no `pgrep`) is thrown, so it cannot read as "no process".
 */
export async function matchesOf(
  search: () => Promise<string>,
): Promise<string> {
  try {
    return await search();
  } catch (error) {
    const exit = error as {code?: unknown; stderr?: unknown};
    if (exit.code === 1 && exit.stderr === '') {
      return '';
    }
    throw error;
  }
}
