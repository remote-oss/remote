/**
 * @fileoverview The text a quick pick or a notification shows that comes from outside the extension (a distribution's
 * name, as listed or as typed). In a quick pick's label, description and detail the editor reads only `$(name)`, as an
 * icon, and `\$(name)` as that text, so the one character put before the text is a backslash before such a `$`. A
 * notification's message reads `[label](target)` as a link, so a backslash goes between each `]` and the `(` after it.
 * Every other backslash, bracket and parenthesis shows as typed. The rules of the other surfaces (a tooltip, a tree
 * label) are theirs.
 */

/** The `$` that opens the editor's icon syntax: `$(name)` or `$(name~animation)`, as its themables module reads it. */
export const ICON_START = /\$(?=\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\))/gu;

/** The `]` of a link's label that a `(` follows, which a notification's message reads as a link to its target. */
const LINK_START = /\](?=\()/gu;

/** Whether a code point is a C0 (U+0000 to U+001F) or C1 (U+0080 to U+009F) control character. */
function isControl(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

/** `value` without its control characters. */
export function withoutControls(value: string): string {
  return Array.from(value)
    .filter(character => !isControl(character.charCodeAt(0)))
    .join('');
}

/** `value` for a quick pick's label: each control character dropped and each icon-opening `$` escaped by a backslash. */
export function quickPickText(value: string): string {
  return withoutControls(value).replace(ICON_START, '\\$&');
}

/** `value` for a notification's message: each control character dropped and a backslash between each `]` and its `(`. */
export function notificationText(value: string): string {
  return withoutControls(value).replace(LINK_START, ']\\');
}
