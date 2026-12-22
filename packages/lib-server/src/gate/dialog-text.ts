/**
 * @fileoverview What the dialogs of a server's licence and download source share: an English template with `{0}`, `{1}`
 * for the values, its translation into the display language, and the wait for a modal's answer that ends early when
 * the connect gives up.
 */

/** Turns an English template into the text for the display language. */
export type Translate = (template: string) => string;

/** Translates the template, then puts the values into its `{n}` places. */
export function filled(
  translate: Translate,
  template: string,
  values: readonly string[] = [],
): string {
  return translate(template).replace(
    /\{(\d+)\}/g,
    (place: string, digits: string) => values[Number(digits)] ?? place,
  );
}

/** The answer, or `onAbort` when `cancellation` fires first; the listener is gone when this settles. */
export async function answeredOrAborted<Answer>(
  answered: Promise<Answer>,
  cancellation: AbortSignal,
  onAbort: Answer,
): Promise<Answer> {
  const waiting: {stop?: () => void} = {};
  const aborted = new Promise<Answer>(resolve => {
    function listener(): void {
      resolve(onAbort);
    }
    cancellation.addEventListener('abort', listener, {once: true});
    waiting.stop = () => {
      cancellation.removeEventListener('abort', listener);
    };
  });
  try {
    return await Promise.race([answered, aborted]);
  } finally {
    waiting.stop?.();
  }
}
