/**
 * @fileoverview acceptance-settings-nudge: what the harness does while the local window has not read a user setting
 * that the harness wrote. On a Windows runner a window can miss the change event of a write to the user settings file
 * (the editor limitation #5203, evidence on #5200) and reads the value once the file changes again. Every 5 s of a
 * pending read-back the file's modification time is set to now, on Windows only, with one line naming the key and the
 * limitation. A touch writes no byte, so it cannot undo a write that the editor or the product makes meanwhile.
 */

/** How long a window may take to read a written setting before the settings file is touched, and between touches. */
const SETTING_NUDGE_MILLISECONDS = 5000;

/** What the nudge needs of its surroundings. */
export interface NudgePorts {
  platform: NodeJS.Platform;
  now: () => number;
  touch: () => void;
  report: (line: string) => void;
}

/** What a touch needs of the file system: no way to write bytes. */
export interface TouchPorts {
  exists: (file: string) => boolean;
  setTimes: (file: string, accessed: Date, modified: Date) => void;
  now: () => Date;
}

/** Sets the modification time of `file` to now, if it exists. */
export function touchedFile(file: string, ports: TouchPorts): void {
  if (ports.exists(file)) {
    const now = ports.now();
    ports.setTimes(file, now, now);
  }
}

/**
 * The step that runs after each unsuccessful poll of the read-back of `key`: on Windows, once 5 s have passed since
 * it was made or since the last touch, it reports the touch and makes it.
 */
export function settingsNudgeOf(ports: NudgePorts, key: string): () => void {
  let last = ports.now();
  return () => {
    if (
      ports.platform === 'win32' &&
      ports.now() - last >= SETTING_NUDGE_MILLISECONDS
    ) {
      last = ports.now();
      ports.report(
        `acceptance: the window has not read ${key} yet; the settings file is touched (editor limitation #5203)\n`,
      );
      ports.touch();
    }
  };
}

/** `poll`, with `nudge` run after each poll that did not succeed: a read that has landed is never followed by a touch. */
export function pollingWithNudge(
  poll: () => Promise<boolean>,
  nudge: () => void,
): () => Promise<boolean> {
  return async () => {
    const succeeded = await poll();
    if (!succeeded) {
      nudge();
    }
    return succeeded;
  };
}
