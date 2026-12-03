import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {makeUnreadable} from '../tests/acceptance/windows/unreadable.ts';

/** The programs `makeUnreadable` runs for `file` on `platform`, with the restore it gives. */
function recordingRun(
  file: string,
  platform: NodeJS.Platform,
): {calls: Array<[string, string[]]>; restore: () => void} {
  const calls: Array<[string, string[]]> = [];
  const restore = makeUnreadable(file, platform, (program, argv) => {
    calls.push([program, argv]);
  });
  return {calls, restore};
}

/** A readable configuration in a folder of its own, with the removal of the folder. */
function readableFile(): [string, () => void] {
  const folder = mkdtempSync(path.join(tmpdir(), 'unreadable-'));
  const file = path.join(folder, 'configuration');
  writeFileSync(file, '{}');
  chmodSync(file, 0o644);
  return [
    file,
    () => {
      rmSync(folder, {recursive: true, force: true});
    },
  ];
}

/** The user the run is, as the Windows environment names it, and what puts the environment back. */
function windowsUser(): () => void {
  const domain = process.env.USERDOMAIN;
  const name = process.env.USERNAME;
  process.env.USERDOMAIN = 'CONTOSO';
  process.env.USERNAME = 'selene';
  return () => {
    if (domain === undefined) {
      delete process.env.USERDOMAIN;
    } else {
      process.env.USERDOMAIN = domain;
    }
    if (name === undefined) {
      delete process.env.USERNAME;
    } else {
      process.env.USERNAME = name;
    }
  };
}

describe('a configuration the CLI cannot read, though it exists (card #3439)', () => {
  it('#3439: on Windows the denial is a deny-read entry for the run’s user, taken away by its own removal', () => {
    const back = windowsUser();
    try {
      const file = 'C:\\run\\c149\\.devcontainer\\devcontainer.json';
      const {calls, restore} = recordingRun(file, 'win32');
      restore();
      deepStrictEqual(calls, [
        ['icacls', [file, '/deny', 'CONTOSO\\selene:(R)']],
        ['icacls', [file, '/remove:d', 'CONTOSO\\selene']],
      ]);
    } finally {
      back();
    }
  });

  it('#3439: on Linux the denial is the file’s mode 000, and the restore puts the mode back', () => {
    const [file, away] = readableFile();
    try {
      const {calls, restore} = recordingRun(file, 'linux');
      restore();
      deepStrictEqual(calls, [
        ['chmod', ['000', file]],
        ['chmod', ['644', file]],
      ]);
    } finally {
      away();
    }
  });

  it('#3439: on macOS the denial is the file’s mode 000, and the restore puts the mode back', () => {
    const [file, away] = readableFile();
    try {
      const {calls, restore} = recordingRun(file, 'darwin');
      restore();
      deepStrictEqual(calls, [
        ['chmod', ['000', file]],
        ['chmod', ['644', file]],
      ]);
    } finally {
      away();
    }
  });

  it('#3439: the default runner mutates the file, and the restore puts its mode back', () => {
    const [file, away] = readableFile();
    try {
      const restore = makeUnreadable(file);
      const denied = statSync(file).mode & 0o777;
      restore();
      deepStrictEqual([denied, statSync(file).mode & 0o777], [0o000, 0o644]);
    } finally {
      away();
    }
  });
});
