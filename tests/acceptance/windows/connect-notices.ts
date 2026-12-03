/**
 * @fileoverview The notices that the connect shows of itself, which a row about something else is not about: the
 * connect's progress titles and the reopen prompt of a folder that holds a configuration.
 */

/** The title of the connect's progress notice (S087). */
export const CONNECTING = 'Connecting to Dev Container (show log)';

/** The title of the progress notice while the configuration is read (S283). */
export const READING = 'Reading Dev Container Configuration (show log)';

/** The stages the editor shows after the connecting title and a colon. */
const STAGES = ['Cloning Repository', 'Installing server', 'Starting server'];

/** The first sentence of the reopen prompt of a folder that holds a configuration (S186). */
const REOPEN_PROMPT = 'Folder contains a Dev Container configuration file.';

/**
 * Whether `text` is a notice that the connect, or the folder's reopen prompt, shows of itself and that no row about a
 * cache is about: a title of the connect's progress in full, with or without one of its stages, or the reopen prompt. A
 * text that only begins with a title, such as one that names a cache after it, is not one.
 */
export function isConnectNotice(text: string): boolean {
  return (
    text === CONNECTING ||
    text === READING ||
    STAGES.some(stage => text === `${CONNECTING}: ${stage}`) ||
    text.startsWith(REOPEN_PROMPT)
  );
}
