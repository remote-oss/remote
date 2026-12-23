/**
 * @fileoverview What the Docker credential step does with the container's `~/.docker/config.json` (F-1005 BR-3, BR-4,
 * BR-12): from the file's text and the connection's fresh value it plans no write (a foreign `credsStore`), a write of
 * the new text, or no write with a helper all the same (JSON that is not an object). Nothing here reads or writes a file.
 */

import {visit} from 'jsonc-parser';

/** The start of a value this feature wrote: the `credsStore` values of the connection's helpers. */
export const OWN_PREFIX = 'dev-containers-';

/** What the step does with the file. */
export type ConfigurationPlan =
  /** The file is left as it is, and no helper is made: a `credsStore` that another tool wrote. */
  | {kind: 'keep'}
  /** The file is left as it is, and the helper is made all the same: JSON that is not an object. */
  | {kind: 'helperOnly'}
  /** The file becomes `text`, after the helper is made. */
  | {kind: 'write'; text: string};

/** A `credsStore` pair in text that is not JSON: its string's span and the string. */
const RAW_PAIR = /"credsStore"\s*:\s*("(?:[^"\\]|\\.)*")/u;

/** Whether a `credsStore` value is the feature's own: empty, or starting with the prefix. */
function isOwn(value: string): boolean {
  return value === '' || value.startsWith(OWN_PREFIX);
}

/** The text with the span `[start, end)` replaced by the JSON string of `value`, and a line feed appended. */
function replaced(
  text: string,
  start: number,
  end: number,
  value: string,
): ConfigurationPlan {
  return {
    kind: 'write',
    text: `${text.slice(0, start)}${JSON.stringify(value)}${text.slice(end)}\n`,
  };
}

/** Where the last top-level `credsStore` value that is a literal starts and how long it is, as JSON takes a repeated key. */
function credsStoreSpan(text: string): {offset: number; length: number} {
  let span = {offset: 0, length: 0};
  visit(text, {
    onLiteralValue: (_value, offset, length, _line, _column, path) => {
      const location = path();
      if (location.length === 1 && location[0] === 'credsStore') {
        span = {offset, length};
      }
    },
  });
  return span;
}

/** The plan for text that is valid JSON. */
function planOfJson(
  text: string,
  parsed: unknown,
  value: string,
): ConfigurationPlan {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {kind: 'helperOnly'};
  }
  if (!Object.hasOwn(parsed, 'credsStore')) {
    return {
      kind: 'write',
      text: `${JSON.stringify({...parsed, credsStore: value}, null, '\t')}\n`,
    };
  }
  const existing = (parsed as Record<string, unknown>).credsStore;
  const {offset, length} = credsStoreSpan(text);
  return typeof existing === 'string' && isOwn(existing)
    ? replaced(text, offset, offset + length, value)
    : {kind: 'keep'};
}

/** The plan for text that is not valid JSON: decided by the raw text. */
function planOfRaw(text: string, value: string): ConfigurationPlan {
  const pair = RAW_PAIR.exec(text);
  if (pair?.[1] !== undefined) {
    const start = pair.index + pair[0].length - pair[1].length;
    const existing: unknown = JSON.parse(pair[1]);
    return typeof existing === 'string' && isOwn(existing)
      ? replaced(text, start, start + pair[1].length, value)
      : {kind: 'keep'};
  }
  const brace = text.indexOf('{');
  return brace < 0
    ? {kind: 'helperOnly'}
    : {
        kind: 'write',
        text: `${text.slice(0, brace + 1)}\n\t"credsStore": ${JSON.stringify(value)}${text.slice(brace + 1)}\n`,
      };
}

/** The file a configuration with only `credsStore` makes: two line feeds after the `}` when the file was absent or blank. */
function onlyCredsStore(value: string, endings: number): ConfigurationPlan {
  return {
    kind: 'write',
    text: `{\n\t"credsStore": ${JSON.stringify(value)}\n}${'\n'.repeat(endings)}`,
  };
}

/**
 * The plan for the file whose text is `text` (nothing when the file is absent) and the connection's `value`. An absent
 * file or one of blanks gets the object with two line feeds after it, an empty file one; a JSON object gets its keys
 * kept and `credsStore` last, or, when its own `credsStore` is there, only that value replaced and a line feed
 * appended; text that is not JSON is decided by a `credsStore` pair in it, else the pair goes in after the first `{`.
 */
export function planConfigurationFile(
  text: string | undefined,
  value: string,
): ConfigurationPlan {
  if (text === undefined) {
    return onlyCredsStore(value, 2);
  }
  if (text.trim() === '') {
    return onlyCredsStore(value, text === '' ? 1 : 2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return planOfRaw(text, value);
  }
  return planOfJson(text, parsed, value);
}
