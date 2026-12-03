/** The words that make a notification's text one of a failure, in lower case. */
const FAILING_WORDS = ['error', 'not found', 'failed'];

/** The first failing word that `text` holds, whatever its case, or none. */
export function failingWordIn(text: string): string | undefined {
  const lower = text.toLowerCase();
  return FAILING_WORDS.find(word => lower.includes(word));
}
