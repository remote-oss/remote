/**
 * @fileoverview The text of the host's Git configuration on its way into the container: the one change the copy makes to
 * the main file, and where the allow-list file of `gpg.ssh.allowedSignersFile` lands.
 */

import path from 'node:path';

/** One line of a configuration file with its line end, so a file joins back byte for byte. */
interface Line {
  text: string;
  end: string;
}

/** The lines of `text`, each with its own line end (`\n`, `\r\n` or `\r`; a last line may have none). */
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let current = '';
  const parts = text.split(/(\r\n|\n|\r)/u);
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) {
      current = part;
    } else {
      lines.push({text: current, end: part});
    }
  }
  if (current !== '' && parts.length % 2 === 1) {
    lines.push({text: current, end: ''});
  }
  return lines;
}

/** The section name of a plain header line (`[core]`, `[Core] # note`), lower case; `undefined` for a subsection. */
function sectionOf(line: string): string | undefined {
  return /^[ \t]*\[([A-Za-z0-9.-]+)\][ \t]*(?:[#;].*)?$/u
    .exec(line)?.[1]
    ?.toLowerCase();
}

/** Whether `line` opens a section of any kind, a subsection (`[branch "x"]`) included. */
function opensSection(line: string): boolean {
  return /^[ \t]*\[/u.test(line);
}

/** Whether a value that ends with `line` goes on in the next line: it ends in an odd number of backslashes. */
function continues(line: string): boolean {
  const slashes = line.length - line.replace(/\\+$/u, '').length;
  return slashes % 2 === 1;
}

/** Whether `line` is a key line of the key `name`, in any letter case. */
function isKey(line: string, name: string): boolean {
  return new RegExp(`^[ \\t]*${name}[ \\t]*(?:=|$|[#;])`, 'iu').test(line);
}

/**
 * The text of the main file for the container: every `editor` key of every `[core]` section is removed, with the lines
 * its value continues on, and a `[core]` section that holds no key and no comment afterwards goes with its header. All
 * else is kept byte for byte: other sections, comments, blank lines, indentation and line ends. A key on the header's
 * own line (`[core] editor = vim`) is not recognized.
 */
export function withoutCoreEditor(text: string): string {
  const lines = linesOf(text);
  const kept: Line[] = [];
  let section: string | undefined;
  let headerAt = -1;
  let removed = false;
  let contentLeft = false;
  let skipping = false;
  function closeSection(): void {
    if (section === 'core' && removed && !contentLeft) {
      kept.splice(headerAt, 1);
    }
  }
  for (const line of lines) {
    if (skipping) {
      skipping = continues(line.text);
      continue;
    }
    if (opensSection(line.text)) {
      closeSection();
      section = sectionOf(line.text);
      headerAt = kept.length;
      removed = false;
      contentLeft = false;
      kept.push(line);
      continue;
    }
    if (section === 'core' && isKey(line.text, 'editor')) {
      removed = true;
      skipping = continues(line.text);
      continue;
    }
    if (line.text.trim() !== '') {
      contentLeft = true;
    }
    kept.push(line);
  }
  closeSection();
  return kept.map(line => line.text + line.end).join('');
}

/**
 * Where the allow-list file named by `hostFile` goes in the container: the host path relative to the host's home,
 * placed under the remote home and normalized, with `..` steps stopping at `/`. `undefined` when the host path is on
 * another drive than the home (a Windows path that has no relative form).
 */
export function allowListTarget(request: {
  hostFile: string;
  hostHome: string;
  remoteHome: string;
  windows: boolean;
}): string | undefined {
  const host = request.windows ? path.win32 : path.posix;
  const relative = host.relative(request.hostHome, request.hostFile);
  if (host.isAbsolute(relative)) {
    return undefined;
  }
  const steps = relative.split(request.windows ? '\\' : '/');
  const parts = request.remoteHome.split('/').filter(part => part !== '');
  for (const step of steps) {
    if (step === '..') {
      parts.pop();
    } else if (step !== '' && step !== '.') {
      parts.push(step);
    }
  }
  return `/${parts.join('/')}`;
}
