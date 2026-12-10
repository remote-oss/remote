/**
 * @fileoverview A Windows folder, a `\\wsl$` folder and the distro list the WSL rows of a local window's commands run
 * against.
 */

import {type FakeRun, utf16Output} from 'lib-wsl/testing/fake-wsl';

/** A signal that is never aborted. */
export const NEVER: AbortSignal = new AbortController().signal;
/** A folder on the Windows side. */
export const FOLDER = 'c:\\work\\app';
/** A folder in the Debian distro, as Windows reaches it. */
export const SHARE = '\\\\wsl$\\Debian\\home\\u\\app';

/** `wsl.exe`'s verbose list: Ubuntu-24.04 the default and running, Debian stopped. */
export const LISTS: FakeRun = {
  kind: 'exits',
  stdout: utf16Output(
    [
      '  NAME            STATE           VERSION',
      '* Ubuntu-24.04    Running         2',
      '  Debian          Stopped         2',
    ].join('\r\n'),
  ),
  status: 0,
};
