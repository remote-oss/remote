import {deepStrictEqual} from 'node:assert';
import {programPlatformOf} from '../../src/engine/program-platform.ts';

const SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app';
const FOLDER = 'C:\\Users\\me\\app';

/** The settings with `executeInWSL` off. */
function settingsOff() {
  return {executeInWSL: false, executeInWSLDistro: ''};
}

/** The settings with `executeInWSL` on, for the distro Ubuntu. */
function settingsOn() {
  return {executeInWSL: true, executeInWSLDistro: 'Ubuntu'};
}

describe('the platform of the Docker program of a folder (card #5686)', () => {
  it('F-0411 AC-23, F-0201 AC-55 (program-platform-settings): a local Windows window with executeInWSL runs the program of any folder in the distro, which is Linux', () => {
    deepStrictEqual(
      [
        programPlatformOf(FOLDER, undefined, settingsOn, 'win32'),
        programPlatformOf(SHARE, undefined, settingsOn, 'win32'),
      ],
      ['linux', 'linux'],
    );
  });

  it('F-0411 AC-23, F-0201 AC-55 (program-platform-share): a local Windows window on a \\\\wsl.localhost share runs the program in that distro with executeInWSL off, and a Windows folder on this machine', () => {
    deepStrictEqual(
      [
        programPlatformOf(SHARE, undefined, settingsOff, 'win32'),
        programPlatformOf(FOLDER, undefined, settingsOff, 'win32'),
      ],
      ['linux', 'win32'],
    );
  });

  it('F-0201 AC-55 (program-platform-here): a remote window, no folder, no WSL settings or another platform keep the editor’s platform', () => {
    deepStrictEqual(
      [
        programPlatformOf(FOLDER, 'ssh-remote', settingsOn, 'win32'),
        programPlatformOf(undefined, undefined, settingsOn, 'win32'),
        programPlatformOf(FOLDER, undefined, undefined, 'win32'),
        programPlatformOf(FOLDER, undefined, settingsOn, 'darwin'),
      ],
      ['win32', 'win32', 'win32', 'darwin'],
    );
  });
});
