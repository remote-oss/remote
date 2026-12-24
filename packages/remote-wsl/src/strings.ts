/**
 * @fileoverview The English texts the activation shows or throws; the composition root translates each for the
 * user's language.
 */

/** The coexistence warning when the other WSL extension is enabled. */
export const STAND_DOWN_WARNING =
  'WSL stays inactive in this window because another extension that connects to WSL distros is enabled. Both use the same commands and settings. Disable one of the two and reload the window.';

/** The button of the coexistence warning. */
export const STAND_DOWN_BUTTON = 'Show Other Extension';

/** What a command that would open a WSL window throws in the browser. */
export const WEB_REJECTION =
  'Local hostAuthority resolutions are not possible in web';

/** Why the browser cannot resolve a WSL window. */
export const WEB_RESOLVE_REFUSAL = 'WSL on the web requires an exec server.';

/** The error of a connect command on a Windows machine without WSL. */
export const WSL_NOT_DETECTED =
  'Windows Subsystem for Linux not detected. The WSL extension requires Windows 10 with the Windows Subsystem for Linux feature installed.';

/** The button of that error that installs WSL. */
export const INSTALL_NOW_BUTTON = 'Install Now';

/** The button of that error that opens the page about installing WSL. */
export const DOCUMENTATION_BUTTON = 'Documentation';

/** The page that tells how to install WSL, which the Documentation button opens. */
export const INSTALL_WSL_PAGE =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-wsl/installing-wsl.md';

/** The message of the failure dialog when the start step ended before it reported that the server listens. */
export const SERVER_CLOSED_UNEXPECTEDLY =
  'VS Code Server for WSL closed unexpectedly.';

/** The message of the failure dialog when a step in the distribution wrote no line for `{0}` seconds. */
export const SERVER_SILENT =
  'VS Code Server for WSL failed to start. No messages received for {0}s';

/** The message of the failure dialog when the server listens but did not report its node path. */
export const SERVER_NODE_MISSING =
  'Did not receive location of the remote node executable';

/** The message of the failure dialog when the Windows-side proxy cannot be set up; `{0}` is the cause. */
export const PROXY_FAILED =
  'Exception while setting up the WSL server proxy: {0}';

/** The detail under the message of every start-failure dialog. */
export const CHECK_WSL_TERMINAL = 'Check WSL terminal for more details.';

/** STR:S041, the refusal of a connect from an editor build that has no commit. */
export const RUNNING_FROM_DEV_UNSUPPORTED =
  'Running from dev not supported yet.';

/** STR:S053, the notification for a distro name that matches no registered distro; `{0}` is the name as written. */
export const UNKNOWN_DISTRO = 'Unknown distro: {0}';

/** STR:S045, the stage of the connect while the distro starts and the probe runs. */
export const STARTING_SUBSYSTEM = 'Starting Linux Subsystem';

/** STR:S021, the stage while the Windows side downloads the server archive. */
export const DOWNLOADING_SERVER = 'Downloading server...';

/** STR:S054, the stage while the extension itself puts the archive into the distro. */
export const UNPACKING_SERVER = 'Unpacking server...';

/** The stage while the distro unpacks the archive; `{0}` is the percentage. */
export const UNPACKING_PERCENT = 'Unpacking: {0}%';

/** The stage while the distro downloads the archive itself; `{0}` is the percentage. */
export const DOWNLOADING_PERCENT = 'Downloading: {0}%';

/** The placeholder of the distro picker (STR:S043). */
export const PICKER_PLACEHOLDER = 'Select WSL distro';

/** The description of the default distro in the picker (STR:S066). */
export const DEFAULT_DISTRO_DESCRIPTION = 'default distro';

/** The description of a WSL 1 distro in the picker (STR:S067). */
export const WSL_ONE_DESCRIPTION = 'wsl1';

/** The picker's last item (STR:S069); `{0}` is the plus icon. */
export const INSTALL_NEW_ITEM = '{0} Install New...';

/** The notice of a connect that finds WSL with no distro (STR:S033). */
export const NO_DISTRO_FOUND =
  'No WSL distros found. New distros can be installed from the Microsoft Store.';

/** The button of that notice that adds a distro (STR:S005). */
export const ADD_DISTRO_BUTTON = 'Add Distro';

/** The name of the terminal that shows the extension's log. */
export const WSL_TERMINAL_NAME = 'WSL';

/** STR:S062, the suffix after a workspace name and the remote indicator's text; `{0}` is the distro's name. */
export const DISTRO_SUFFIX = 'WSL: {0}';

/** STR:S042, the remote indicator's hover; `{0}` is the distro's name and `{1}` its WSL version. */
export const DISTRO_TOOLTIP = 'Running in {0} (WSL {1})';

/** The remote indicator's hover for a distro whose WSL version the list does not give; `{0}` is its name. */
export const DISTRO_TOOLTIP_NO_VERSION = 'Running in {0}';

/** STR:S044, the placeholder of the install picker. */
export const ADD_DISTRO_PLACEHOLDER = 'Select the WSL distro to install';

/** STR:S068, the install picker's last entry; `{0}` is the globe icon. */
export const BROWSE_STORE_TEMPLATE = '{0} Browse Store...';

/** The last word of a distro row's hover in the window connected to that distro (STR:S011). */
export const CONNECTED_HOVER = 'Connected';

/** The last words of every other distro row's hover (STR:S035). */
export const NOT_CONNECTED_HOVER = 'Not Connected';

/** The question of Delete Distro's modal (STR:S006); `{0}` is the distro's name. */
export const DELETE_DISTRO_QUESTION =
  'Are you sure you want to permanently delete the distro `{0}` including all its data?';

/** The primary button of that modal (STR:S014). */
export const DELETE_DISTRO_BUTTON = 'Delete';
