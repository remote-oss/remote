/**
 * @fileoverview The rows of the source pick of Clone Repository in Container Volume, as the typed text changes: the
 * row that clones the typed text, once there is text, above the GitHub row when the GitHub source is offered; and the
 * source text a repository picked on GitHub gives.
 */
import type { Translate } from '../surfaces/engine-dialogs.ts';
/** A row of the source pick: what choosing it does, its label, and its description; or a separator. */
export type SourceRow = {
    kind: 'url';
    label: string;
    description: string;
} | {
    kind: 'github';
    label: string;
    description: string;
} | {
    kind: 'separator';
    label: string;
};
/** How the GitHub row is offered: with the full label from a local window, the short one from a remote one, or not. */
export type GithubOffer = 'local' | 'remote' | 'none';
/**
 * The rows for `value` as typed: with text, the clone row with the text, its surrounding whitespace removed, then the
 * GitHub row; without, the GitHub row under the remote sources separator, or nothing when it isn't offered.
 */
export declare function sourceRowsOf(value: string, translate: Translate, offer: GithubOffer): SourceRow[];
/** A repository picked on GitHub: its address, and the branch picked, if one was. */
export interface PickedRepository {
    url: string;
    branch?: string;
}
/** The source text a picked repository gives: its address, with the branch as a GitHub branch URL when one was picked. */
export declare function pickedSourceOf(picked: PickedRepository): string;
