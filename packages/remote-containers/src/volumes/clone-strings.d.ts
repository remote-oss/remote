/**
 * @fileoverview The texts of Clone Repository in Container Volume, by their string ids, and the text one of them gives
 * with its values.
 */
import type { Translate } from '../surfaces/engine-dialogs.ts';
/** The English template of each text, by the id of the editor's string table, or by a name of ours. */
declare const CLONE_TEMPLATES: {
    readonly S051: "Cannot access the head repository of the Pull Request.";
    readonly S052: "Cannot access the repository '{0}'.";
    readonly S067: "Choose a repository to clone in a Container Volume";
    readonly S068: "Choose which repository to clone";
    readonly S071: "Clone a repository from {0} in a Container Volume";
    readonly S072: "Clone git repository from URL";
    readonly S096: "Could not analyze the URL.";
    readonly S164: "Enter a GitHub pull request url";
    readonly S178: "Failed to handle the URI '{0}' expected a 'url' query parameter.";
    readonly S180: "Failed to parse scheme of URI";
    readonly S210: "Invalid URI";
    readonly S212: "Invalid pull request URL '{0}'.";
    readonly S213: "Invalid pull request url";
    readonly S075: "Cloning a repository in a Dev Container may execute arbitrary code.";
    readonly S252: "Only clone a repository in a Dev Container if you trust its authors.";
    readonly S422: "e.g. https://github.com/owner/repo/pull/123";
    readonly S414: "You must select a container configuration since the repository does not contain a dev container configuration. Without a dev container configuration the container cannot be started.";
    readonly gotIt: "Got It";
    readonly learnMore: "Learn More";
    readonly sourcePlaceholder: "Provide repository URL or pick a repository source.";
    readonly hostKeyContinue: "Continue";
    readonly selectConfiguration: "Select Configuration";
    readonly cancel: "Cancel";
    readonly github: "GitHub";
    readonly remoteSources: "remote sources";
};
/** The name of a text of the clone's command. */
export type CloneTextName = keyof typeof CLONE_TEMPLATES;
/** The text named `name` in the display language, filled with `values`. */
export declare function cloneText(name: CloneTextName, translate: Translate, values?: readonly string[]): string;
export {};
