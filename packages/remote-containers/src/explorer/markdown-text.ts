/**
 * @fileoverview A plain text as the markdown that shows it as it is: a row's tooltip as a `MarkdownString` reads the
 * same words as the string, and the tree's accessibility label then does not take the tooltip for its label.
 */

/** The characters that markdown takes for syntax, which a backslash before them makes plain. */
const SYNTAX = /[\\`*_{}[\]()#+\-!~&]/gu;

/** `text` written so that markdown shows exactly it: syntax characters escaped, runs of blanks kept, a line break kept. */
export function markdownOfText(text: string): string {
  return text
    .replace(SYNTAX, '\\$&')
    .replace(/[ \t]+/gu, blanks => '&nbsp;'.repeat(blanks.length))
    .replace(/>/gu, '\\>')
    .replace(/\n/gu, '\n\n');
}
