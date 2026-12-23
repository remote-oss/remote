/**
 * @fileoverview The text a quick pick shows that comes from outside the extension (a distribution's friendly name):
 * the editor reads only `$(name)` in a quick pick's label, description and detail, as an icon, and `\$(name)` as that
 * text, so the one character put before the text is a backslash before such a `$`. Every other backslash, bracket and
 * parenthesis shows as typed. The rules of the other surfaces (a notification, a tooltip, a tree label) are theirs.
 */

/** The `$` that opens the editor's icon syntax: `$(name)` or `$(name~animation)`, as its themables module reads it. */
const ICON_START = /\$(?=\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\))/gu;

/** Whether a code point is a C0 (U+0000 to U+001F) or C1 (U+0080 to U+009F) control character. */
function isControl(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

/** `value` for a quick pick's label: each control character dropped and each icon-opening `$` escaped by a backslash. */
export function quickPickText(value: string): string {
  return Array.from(value)
    .filter(character => !isControl(character.charCodeAt(0)))
    .join('')
    .replace(ICON_START, '\\$&');
}
