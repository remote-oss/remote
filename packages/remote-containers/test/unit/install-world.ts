/**
 * @fileoverview A machine in memory for the install command's rows: a disk of folders, files and links, a clipboard,
 * a user `Path`, and a dialog that answers from a script and records what it showed.
 */

import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {
  InstallDialog,
  InstallPorts,
} from '../../src/cli-bin/install-command.ts';

/** One entry of the disk. */
export type DiskEntry =
  | {kind: 'folder'; writable?: boolean}
  | {kind: 'file'}
  | {kind: 'link'; target: string};

/** The machine of one row: its ports and what they recorded. */
export interface InstallWorld {
  ports: InstallPorts;
  disk: Map<string, DiskEntry>;
  shown: InstallDialog[];
  clipboard: string[];
  userPath: {value: string[]};
  answers: Array<string | undefined>;
  logged: () => string[];
  /** Runs `during` when the next dialog is shown, before it is answered. */
  onShow: Array<(() => void) | undefined>;
}

const CLI_BIN = '/store/cli-bin';
/** The launcher the links point at. */
export const LAUNCHER = `${CLI_BIN}/devcontainer`;

/** The entry `entry` names after following its links, or none. */
function resolved(
  disk: Map<string, DiskEntry>,
  entry: string,
): DiskEntry | undefined {
  let current = disk.get(entry);
  for (let hops = 0; current?.kind === 'link' && hops < 8; hops += 1) {
    current = disk.get(current.target);
  }
  return current?.kind === 'link' ? undefined : current;
}

/** A world on Linux (or `platform`), with `entries` on the disk and `pathText` as the window's PATH. */
export function installWorld(
  options: {
    platform?: NodeJS.Platform;
    pathText?: string | undefined;
    entries?: Record<string, DiskEntry>;
    answers?: Array<string | undefined>;
  } = {},
): InstallWorld {
  const disk = new Map<string, DiskEntry>([
    [LAUNCHER, {kind: 'file'}],
    ...Object.entries(options.entries ?? {}),
  ]);
  const sink = new MemorySink();
  const world: InstallWorld = {
    disk,
    shown: [],
    clipboard: [],
    userPath: {value: []},
    answers: [...(options.answers ?? [])],
    logged: () => sink.lines.map(line => line.message),
    onShow: [],
    ports: undefined as unknown as InstallPorts,
  };
  world.ports = {
    platform: options.platform ?? 'linux',
    home: '/home/user',
    pathText: 'pathText' in options ? options.pathText : '/usr/bin',
    delimiter: options.platform === 'win32' ? ';' : ':',
    cliBinFolder: CLI_BIN,
    launcher: LAUNCHER,
    candidates: {
      kindOf: entry => {
        const found = resolved(disk, entry);
        return Promise.resolve(
          found === undefined
            ? 'missing'
            : found.kind === 'folder'
              ? 'folder'
              : 'other',
        );
      },
      writable: folder => {
        const found = resolved(disk, folder);
        return Promise.resolve(
          found?.kind === 'folder' && found.writable !== false,
        );
      },
    },
    exists: entry => Promise.resolve(resolved(disk, entry) !== undefined),
    linkTarget: entry => {
      const found = disk.get(entry);
      return Promise.resolve(found?.kind === 'link' ? found.target : undefined);
    },
    makeLink: (target, entry) => {
      const folder = disk.get(path.posix.dirname(entry));
      if (disk.has(entry)) {
        return Promise.reject(
          Object.assign(new Error('exists'), {code: 'EEXIST'}),
        );
      }
      if (folder?.kind !== 'folder' || folder.writable === false) {
        return Promise.reject(
          Object.assign(new Error('denied'), {code: 'EACCES'}),
        );
      }
      disk.set(entry, {kind: 'link', target});
      return Promise.resolve();
    },
    removeLink: entry => {
      if (disk.get(entry)?.kind === 'link') {
        disk.delete(entry);
      }
      return Promise.resolve();
    },
    userPath: {
      contains: folder =>
        Promise.resolve(
          world.userPath.value.some(
            entry => entry.toLowerCase() === folder.toLowerCase(),
          ),
        ),
      append: folder => {
        world.userPath.value.push(folder);
        return Promise.resolve();
      },
    },
    writeClipboard: text => {
      world.clipboard.push(text);
      return Promise.resolve();
    },
    show: dialog => {
      world.shown.push(dialog);
      world.onShow.shift()?.();
      return Promise.resolve(world.answers.shift());
    },
    translate: template => template,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  return world;
}
