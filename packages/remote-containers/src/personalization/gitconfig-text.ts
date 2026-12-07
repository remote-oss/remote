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

/** The lines of `text`, each with its own line end (`\n` or `\r\n`, which are the ends Git reads; a last line may have none). */
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let current = '';
  const parts = text.split(/(\r\n|\n)/u);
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

/** A plain header line (`[core]`, `[Core] # note`, `[core] editor = vim`): the header, its lower-case name, and what follows it. */
function headerOf(
  line: string,
): {header: string; name: string; rest: string} | undefined {
  const found = /^([ \t]*\[([A-Za-z0-9.-]+)\])(.*)$/u.exec(line);
  return found === null
    ? undefined
    : {
        header: String(found[1]),
        name: String(found[2]).toLowerCase(),
        rest: String(found[3]),
      };
}

/** Whether `text` holds nothing or only a comment. */
function isBlankOrComment(text: string): boolean {
  return /^[ \t]*(?:[#;].*)?$/u.test(text);
}

/** Whether `line` opens a section of any kind, a subsection (`[branch "x"]`) included. */
function opensSection(line: string): boolean {
  return /^[ \t]*\[/u.test(line);
}

/** How a value is read as a line is scanned: whether it goes on in the next line, and whether a quote is still open. */
interface ValueScan {
  continues: boolean;
  quote: boolean;
}

/**
 * Scans the value text of a key line the way Git reads it: a backslash takes the next character (a backslash at the
 * end of the line goes on in the next line), a `"` opens or closes a quote, and a `#` or `;` outside a quote starts a
 * comment that runs to the end of the line, backslash included. `quote` is the quote still open from the line before.
 */
function scanValue(value: string, quote: boolean): ValueScan {
  let quoted = quote;
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    if (char === '\\') {
      if (index === value.length - 1) {
        return {continues: true, quote: quoted};
      }
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === '#' || char === ';')) {
      break;
    }
  }
  return {continues: false, quote: quoted};
}

/** The scan of a key line: its value is what follows the first `=`; a key with none has no value to go on. */
function scanKeyLine(line: string): ValueScan {
  const equals = line.indexOf('=');
  return equals === -1
    ? {continues: false, quote: false}
    : scanValue(line.slice(equals + 1), false);
}

/** Whether `line` is a key line of the key `name`, in any letter case. */
function isKey(line: string, name: string): boolean {
  return new RegExp(`^[ \\t]*${name}[ \\t]*(?:=|$|[#;])`, 'iu').test(line);
}

/**
 * The text of the main file for the container: every `editor` key of every `[core]` section is removed, with the lines
 * its value continues on, and a `[core]` section left with no key and no comment goes with its header (blank lines
 * stay); a section that still holds a comment line, or a comment on its header line, keeps its header. A key on the
 * header's own line (`[core] editor = vim`) goes too, and the line becomes the bare header. All else is
 * kept byte for byte: other sections, comments, blank lines, indentation and line ends.
 */
export function withoutCoreEditor(text: string): string {
  const lines = linesOf(text);
  const kept: Line[] = [];
  let section: string | undefined;
  let headerAt = -1;
  let removed = false;
  let keyLeft = false;
  let commentLeft = false;
  let goingOn: ValueScan | undefined;
  let dropping = false;
  function closeSection(): void {
    if (section === 'core' && removed && !keyLeft && !commentLeft) {
      kept.splice(headerAt, 1);
    }
  }
  for (const line of lines) {
    if (goingOn?.continues === true) {
      goingOn = scanValue(line.text, goingOn.quote);
      if (!dropping) {
        kept.push(line);
      }
      continue;
    }
    dropping = false;
    goingOn = undefined;
    if (opensSection(line.text)) {
      closeSection();
      const header = headerOf(line.text);
      section = header?.name;
      headerAt = kept.length;
      removed = false;
      keyLeft = false;
      const rest = header?.rest ?? '';
      commentLeft = rest.trim() !== '' && isBlankOrComment(rest);
      if (header?.name === 'core' && !isBlankOrComment(rest)) {
        if (isKey(rest.trimStart(), 'editor')) {
          removed = true;
          dropping = true;
          goingOn = scanKeyLine(rest);
          kept.push({text: header.header, end: line.end});
          continue;
        }
        keyLeft = true;
      }
      goingOn = scanKeyLine(rest);
      kept.push(line);
      continue;
    }
    if (section === 'core' && isKey(line.text, 'editor')) {
      removed = true;
      dropping = true;
      goingOn = scanKeyLine(line.text);
      continue;
    }
    if (!isBlankOrComment(line.text)) {
      keyLeft = true;
      goingOn = scanKeyLine(line.text);
    } else if (line.text.trim() !== '') {
      commentLeft = true;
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
