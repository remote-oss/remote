/**
 * @fileoverview What the rows of Install devcontainer CLI share (card #3828, F-1201): the dialog as the editor draws it,
 * read whole, and the command run without waiting for its dialog.
 */
/** The detail of a success: the command's name is the launcher's, which an Insiders editor names `devcontainer-insiders`. */
export declare function secondLine(command: string): string[];
/** What a dialog shows, as a row compares it. */
export interface Shown {
    message: string;
    details: string[];
    buttons: string[];
    primary: string | undefined;
    kind: string | undefined;
}
/** Waits for the dialog of window `name` whose message, or its one line of text, is `text`, and reads it; a timeout names the dialog it saw last. */
export declare function dialogShown(name: string, text: string): Promise<Shown>;
/** Runs the command in `name` without waiting: its dialog holds the call open. */
export declare function runCommand(name: string): Promise<void>;
/**
 * The notifications the extension raised in window `name` so far, by their source, read from the notification centre,
 * which keeps a notification after its toast went (the containers extension keeps no record of what it shows, unlike
 * Remote - SSH's). Core's own notices, the shell environment's among them, carry no extension's source.
 */
export declare function extensionNoticesOf(windowName: string): Promise<string[]>;
