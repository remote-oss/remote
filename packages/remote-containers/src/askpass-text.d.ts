/**
 * @fileoverview What the text of a question that ssh or git asks through the askpass program says of its kind.
 */
/** Whether `text` is ssh's question about a host key it doesn't know yet. */
export declare function isHostKeyQuestion(text: string): boolean;
