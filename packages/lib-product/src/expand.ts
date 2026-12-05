/**
 * @fileoverview expand: a server archive URL template with `${name}` placeholders, made into one absolute URL.
 */

/** The placeholder values: the host's platform and the editor's own facts. */
export interface PlaceholderValues {
  readonly operatingSystem: string;
  readonly architecture: string;
  readonly commit: string;
  readonly quality: string;
  readonly version: string;
  /** Empty when the product has no release tag. */
  readonly release: string;
  readonly applicationName: string;
}

/** A placeholder name as templates write it. */
export type PlaceholderName =
  | 'os'
  | 'arch'
  | 'commit'
  | 'quality'
  | 'version'
  | 'release'
  | 'applicationName';

function fieldOf(name: PlaceholderName): keyof PlaceholderValues {
  if (name === 'os') {
    return 'operatingSystem';
  }
  if (name === 'arch') {
    return 'architecture';
  }
  return name;
}

/** The names every template may use; `applicationName` only where a policy allows it. */
export const BASE_PLACEHOLDERS: readonly PlaceholderName[] = [
  'os',
  'arch',
  'commit',
  'quality',
  'version',
  'release',
];

/** The outcome of an expansion: the URL, or why the template gives none. */
export type Expansion =
  | {readonly kind: 'url'; readonly address: string}
  | {readonly kind: 'unknownPlaceholder'; readonly name: string}
  | {readonly kind: 'noValue'; readonly name: string}
  | {readonly kind: 'notHttpUrl'; readonly value: string};

const PLACEHOLDER = /\$\{([^}]*)\}/g;

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    // A value the URL parser rejects is not an absolute URL.
    return false;
  }
}

function isAllowed(
  name: string,
  allowedNames: readonly PlaceholderName[],
): name is PlaceholderName {
  return (allowedNames as readonly string[]).includes(name);
}

/**
 * Replaces every `${name}` of `template` with its value. A name outside `allowedNames` gives
 * `unknownPlaceholder`; with `noValue` on, the first allowed placeholder in template order whose value is the empty
 * string, `${release}` excepted, gives `noValue` before the URL check; a result that is not an absolute http or
 * https URL gives `notHttpUrl`. A template without placeholders is one URL for every host.
 */
export function expand(
  template: string,
  values: PlaceholderValues,
  allowedNames: readonly PlaceholderName[],
  options: {readonly noValue?: boolean} = {},
): Expansion {
  const {text, unknown} = fill(template, values, allowedNames);
  if (unknown !== undefined) {
    return {kind: 'unknownPlaceholder', name: unknown};
  }
  if (options.noValue) {
    for (const matched of template.matchAll(PLACEHOLDER)) {
      const name = matched[1];
      if (
        name !== undefined &&
        isAllowed(name, allowedNames) &&
        name !== 'release' &&
        values[fieldOf(name)] === ''
      ) {
        return {kind: 'noValue', name};
      }
    }
  }
  return isHttpUrl(text)
    ? {kind: 'url', address: text}
    : {kind: 'notHttpUrl', value: text};
}

/**
 * `template` with each placeholder of `allowedNames` replaced by its value, and the first other name, if any. A value
 * is never scanned again, so one that holds a placeholder keeps it.
 */
export function fill(
  template: string,
  values: PlaceholderValues,
  allowedNames: readonly PlaceholderName[],
): {readonly text: string; readonly unknown: string | undefined} {
  let unknown: string | undefined;
  const text = template.replace(PLACEHOLDER, (matchedText, name: string) => {
    if (isAllowed(name, allowedNames)) {
      return values[fieldOf(name)];
    }
    unknown ??= name;
    return matchedText;
  });
  return {text, unknown};
}
