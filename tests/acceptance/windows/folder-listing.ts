/**
 * @fileoverview The listing of a folder that may not exist yet (card #3120): only the error that says the folder is
 * missing means there are no entries, and every other failure reaches the row, because an empty answer for a failed
 * read looks the same as a folder that is still empty.
 */

/** Whether `caught` is the failure of a listing whose folder is missing: its program said so on its error output. */
function isMissingFolder(caught: unknown): boolean {
  const stderr = (caught as {stderr?: unknown} | null | undefined)?.stderr;
  return (
    typeof stderr === 'string' && stderr.includes('No such file or directory')
  );
}

/** The entries `list` prints, one to a line; none when the folder is missing, and any other failure is thrown. */
export async function entriesOrNone(
  list: () => Promise<{stdout: string}>,
): Promise<string[]> {
  try {
    const {stdout} = await list();
    return stdout.split('\n').filter(entry => entry !== '');
  } catch (caught) {
    if (isMissingFolder(caught)) {
      return [];
    }
    throw caught;
  }
}

/**
 * The entries as {@link entriesOrNone} gives them, for a check inside a wait: a failure of the listing itself (an engine
 * that answers late, a container that is not running yet) carries `notYet`, so the wait keeps polling through it and
 * names the last such failure when its bound ends.
 */
export async function entriesForWait(
  list: () => Promise<{stdout: string}>,
): Promise<string[]> {
  try {
    return await entriesOrNone(list);
  } catch (caught) {
    const stderr = (caught as {stderr?: unknown} | null | undefined)?.stderr;
    const said =
      typeof stderr === 'string' && stderr.trim() !== ''
        ? stderr.trim()
        : String(caught);
    throw Object.assign(new Error(`the listing failed: ${said}`), {
      notYet: true,
    });
  }
}
