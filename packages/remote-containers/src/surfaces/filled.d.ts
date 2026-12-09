/**
 * @fileoverview A template with `{0}`, `{1}` for its values, translated first.
 */
import type { Translate } from './engine-dialogs.ts';
/** The translated template with each `{n}` replaced by `texts[n]`; a place with no text stays as written. */
export declare function filled(translate: Translate, template: string, texts?: readonly string[]): string;
