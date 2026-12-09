/**
 * @fileoverview What kind of question git or ssh asks through the askpass program during a clone's checks, which
 * decides how the window shows it: a user name in plain text, a password or passphrase masked, a host key as a pick.
 */
/** How a question of a clone's check is shown. */
export type ClonePromptSurface = 'plainInput' | 'maskedInput' | 'hostKeyPick';
/** The surface of a question's text: any question that isn't one of the two plain ones is masked. */
export declare function classifyClonePrompt(text: string): ClonePromptSurface;
