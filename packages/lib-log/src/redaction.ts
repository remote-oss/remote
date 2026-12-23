/** The marker a named secret or an unmarked run becomes. */
const MARKER = '[redacted]';

/** The length at which a run of word characters is a token. */
const MIN_RUN = 32;

/**
 * The shape of a token a caller may have missed naming: a run of 32 or more word characters. The matches are
 * maximal; the run rule then trims the outer hyphens, so a hyphen glued to a run belongs to its neighbour.
 */
const RUN_SHAPE = /[A-Za-z0-9_-]{32,}/g;

/**
 * The alternatives of a whole-word commit id (40 hex) or digest (64 hex), or an OpenSSH key fingerprint (`SHA256:` and 43
 * characters of base64, which may hold `+` and `/`). These are not secrets, so they are carved out of a message before the
 * run rule.
 */
const ID_ALTERNATIVES = String.raw`\b(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})\b|\bSHA256:[A-Za-z0-9+/]{43}(?![A-Za-z0-9+/])`;

/** The characters of a word for the whole-word rule of a readable text: the ones a run is made of. */
const WORD_CHARACTER = '[A-Za-z0-9_-]';

/** `text` as a pattern that matches exactly it. */
function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * The pattern whose matches are carved out of a message before the run rule: the ids, and each readable text that is a
 * whole word (no word character before or after it). The capturing group lets a split keep each match in place while the
 * pieces between them are scanned for runs. Longer texts come first, so a text that holds another is matched whole.
 */
function carveOutPattern(readable: readonly string[]): RegExp {
  const texts = readable
    .filter(text => text.length > 0)
    .toSorted((first, second) => second.length - first.length)
    .map(text => `(?<!${WORD_CHARACTER})${escaped(text)}(?!${WORD_CHARACTER})`);
  return new RegExp(`(${[ID_ALTERNATIVES, ...texts].join('|')})`, 'g');
}

/**
 * Replace every run of word characters of 32 or more that does not itself start or end with a hyphen by the
 * marker, leaving the rest of the piece. The outer hyphens of a longer candidate stay in place, so the marker
 * never eats a separator.
 */
function markRuns(piece: string): string {
  return piece.replace(RUN_SHAPE, wordRun => {
    const inner = wordRun.replace(/^-+|-+$/g, '');
    return inner.length >= MIN_RUN ? wordRun.replace(inner, MARKER) : wordRun;
  });
}

/**
 * Replace every named secret with the fixed marker, then split the message on its whole-word commit and digest
 * ids, key fingerprints and readable texts, redact the runs in the pieces between them, and join the pieces and the
 * carved-out spans back together. A named secret is replaced first, so a readable text that equals one is marked too.
 * An id carved out of a longer run keeps its neighbours readable while the run around it is still marked. The marker is
 * applied once per span, so a carved-out span and a pre-existing marker are never touched.
 */
export function redact(
  message: string,
  secrets: readonly string[],
  readable: readonly string[] = [],
): string {
  let result = message;
  for (const namedSecret of secrets) {
    if (namedSecret.length > 0) {
      result = result.split(namedSecret).join(MARKER);
    }
  }
  return result
    .split(carveOutPattern(readable))
    .map((part, index) => (index % 2 === 0 ? markRuns(part) : part))
    .join('');
}
