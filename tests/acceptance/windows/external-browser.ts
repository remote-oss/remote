/**
 * @fileoverview How a row sees a link the editor opens in a browser on macOS. There core opens it through
 * LaunchServices, which no `xdg-open` on the PATH catches; but a link of `http` or `https` goes to the program named by
 * the user setting `workbench.externalBrowser` when that is set, and the editor's `open` package then runs
 * `open -a <name> <link>` with the `open` found on the editor's own PATH. A recording `open` first on that PATH, and the
 * setting naming the application it is asked for, give the rows the link as the recording `xdg-open` does on Linux.
 */

/** The application name the setting gives, which the recording `open` answers to. */
export const BROWSER_NAME = 'acceptance-browser';

/** The user setting that names the browser core opens `http` and `https` links with. */
export const BROWSER_SETTING = 'workbench.externalBrowser';

/** The macOS program that opens things, to which every call that is not for the recording browser goes. */
const SYSTEM_OPEN = '/usr/bin/open';

/**
 * The text of the recording `open`, which sits in the run's browser folder: asked for the recording browser it appends
 * the link to the file the rows read, and any other call goes to `systemOpen` unchanged.
 */
export function openStandIn(systemOpen: string = SYSTEM_OPEN): string {
  return [
    '#!/bin/sh',
    `if [ "$1" = -a ] && [ "$2" = ${BROWSER_NAME} ]; then`,
    '  printf \'%s\\n\' "$3" >> "$(dirname "$0")/../browser-urls-dropped"',
    'else',
    `  exec '${systemOpen}' "$@"`,
    'fi',
    '',
  ].join('\n');
}

/** The text of the recording `xdg-open`, which appends the addresses it is asked to open to the run's `browser-urls`. */
export function xdgOpenStandIn(): string {
  return '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$(dirname "$0")/../browser-urls-dropped"\n';
}

/** The file name of the recording browser on Windows, where `open` starts the application the setting names through PowerShell and finds it by its extension on the PATH. */
export const WINDOWS_BROWSER_FILE = `${BROWSER_NAME}.cmd`;

/**
 * The text of the recording browser on Windows: it appends its first argument, the link, without the quotes it arrives
 * in, to the file the rows read. The link is taken through a quoted `set` and echoed by delayed expansion, so that an
 * `&` or a `^` in it is text and not a command.
 */
export function windowsBrowserStandIn(): string {
  return [
    '@echo off',
    'setlocal EnableDelayedExpansion',
    'set "link=%~1"',
    '>> "%~dp0..\\browser-urls-dropped" echo(!link!',
    '',
  ].join('\r\n');
}

/** The addresses the recording browser recorded, from the text of its file, whichever line ending its writer used. */
export function recordedUrls(text: string): string[] {
  return text.split(/\r?\n/).filter(line => line !== '');
}

/** The user settings with the recording browser named as the one that opens links. */
export function withBrowser(
  settings: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return {...settings, [BROWSER_SETTING]: BROWSER_NAME};
}
