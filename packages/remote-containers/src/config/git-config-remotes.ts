/**
 * @fileoverview The URLs of the remotes a repository's `.git/config` names, from the file's text, in the form
 * `git config --get-regexp '^remote\..*\.url$'` prints them: one `remote.<name>.url <url>` line for each. A host
 * folder's file is read through the editor's file system, where no `git` runs, so its text is read here instead.
 */

/** The section header of a remote: `[remote "origin"]`, the words in any case. */
const REMOTE_SECTION = /^\s*\[\s*remote\s+"([^"]*)"\s*\]\s*(?:[#;].*)?$/iu;

/** Any section header. */
const SECTION = /^\s*\[/u;

/** The `url` key of a section and its value, the key in any case; a comment after the value is not kept. */
const URL_LINE = /^\s*url\s*=\s*(.*?)\s*(?:[#;].*)?$/iu;

/**
 * The `remote.<name>.url <url>` lines of the `.git/config` text `text`, in the file's order; none when it names no
 * remote with a URL.
 */
export function remoteLinesOfGitConfig(text: string): string | undefined {
  const lines: string[] = [];
  let remote: string | undefined;
  for (const line of text.split(/\r?\n/u)) {
    const section = REMOTE_SECTION.exec(line);
    if (section !== null) {
      remote = section[1];
    } else if (SECTION.test(line)) {
      remote = undefined;
    } else if (remote !== undefined) {
      const url = URL_LINE.exec(line)?.[1];
      if (url !== undefined && url !== '') {
        lines.push(`remote.${remote}.url ${url}`);
      }
    }
  }
  return lines.length === 0 ? undefined : lines.join('\n');
}
