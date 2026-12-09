/**
 * @fileoverview The title of the progress a WSL connect shows, as a link that runs the command which shows the WSL log.
 */

/** The English title of the connect progress, before the distro: English only, neither translated nor in the localisation bundle. */
const CONNECT_TITLE_TEMPLATE = 'Starting VS Code in WSL ({0})';

/** The characters the editor reads as Markdown link syntax, and the backslash that would cancel an escape put before the next one. */
const LINK_SYNTAX = /[\\[\]()]/gu;

/** The connect progress title for the distro `registered`, as a Markdown link that runs `remote-wsl.showLog`. */
export function connectProgressTitle(registered: string): string {
  const escaped = registered.replace(LINK_SYNTAX, '\\$&');
  return `[${CONNECT_TITLE_TEMPLATE.replace('{0}', () => escaped)}](command:remote-wsl.showLog)`;
}
