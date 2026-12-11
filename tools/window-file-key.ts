/**
 * @fileoverview The key a launch's per-window files are named by. A window name of at most 200 bytes that holds no
 * character a Windows file name refuses is its own key. Any other name is a key of at most 197 bytes, so that a window
 * opened on a 300-character folder still gets files the launch's filesystem can hold, and a window named
 * `${containerEnv:M}` gets files of its own on Windows rather than a stream of a file named `${containerEnv` (#5328).
 */

import {createHash} from 'node:crypto';

/** The longest leading part of `name` of at most `bytes` bytes, ending on a character boundary. */
function prefixOf(name: string, bytes: number): string {
  let prefix = '';
  let size = 0;
  for (const character of name) {
    const width = Buffer.byteLength(character, 'utf8');
    if (size + width > bytes) {
      break;
    }
    prefix += character;
    size += width;
  }
  return prefix;
}

/**
 * Whether a Windows file name refuses `character`: `"`, `*`, `/`, `:`, `<`, `>`, `?`, `\`, `|` and the control
 * characters.
 */
function refused(character: string): boolean {
  return (
    (character.codePointAt(0) ?? 0) < 0x20 || '"*/:<>?\\|'.includes(character)
  );
}

/** `name` with each character a Windows file name refuses written as `_`. */
function keptCharacters(name: string): string {
  let kept = '';
  for (const character of name) {
    kept += refused(character) ? '_' : character;
  }
  return kept;
}

/**
 * The key a launch's per-window files for the window named `name` are named by: the name itself, or its first 180 bytes
 * with each refused character written as `_`, a mark and the first 16 hex digits of the name's SHA-256.
 */
export function windowFileKey(name: string): string {
  const kept = keptCharacters(name);
  if (kept === name && Buffer.byteLength(name, 'utf8') <= 200) {
    return name;
  }
  const hash = createHash('sha256')
    .update(name, 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `${prefixOf(kept, 180)}~${hash}`;
}
