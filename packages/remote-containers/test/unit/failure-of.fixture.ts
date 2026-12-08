/**
 * @fileoverview The failure a promise ends with, as the row reads it.
 */

/** The message of the failure `promise` ends with, or `no failure` when it does not fail. */
export async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no failure';
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught);
  }
}
