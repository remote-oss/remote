/**
 * @fileoverview The four Reopen Folder commands over the window's origin: what each of them calls, or refuses, per
 * the origin and the open folder.
 */

import {deepStrictEqual} from 'node:assert';
import type {OpenerHost} from 'lib-authority';
import type {ReopenOrigin} from '../../src/authority/payload.ts';
import {
  reopenOriginHandlersOf,
  type ReopenOriginPorts,
} from '../../src/open/reopen-origin.ts';
import {settled} from './pending.ts';

/** The window the command reads, faked: the origin and the folder it reports, the calls the opener saw, the texts shown. */
function windowOf(
  origin: ReopenOrigin | undefined,
  folderOpen: boolean,
  onVolume = false,
  onSSHVolume = false,
  attached = false,
  onWSLVolume = false,
): {ports: ReopenOriginPorts; calls: unknown[][]; texts: string[]} {
  const calls: unknown[][] = [];
  const texts: string[] = [];
  const host: OpenerHost = {
    executeCommand: (command: string, ...parameters: unknown[]) => {
      calls.push([command, ...parameters]);
      return Promise.resolve();
    },
    addressOf: parts => parts,
  };
  const ports: ReopenOriginPorts = {
    origin: () => origin,
    folderOpen: () => folderOpen,
    attached: () => attached,
    onVolume: () => onVolume,
    onSSHVolume: () => onSSHVolume,
    onWSLVolume: () => onWSLVolume,
    opener: host,
    inform: text => {
      texts.push(text);
    },
    translate: template => template,
  };
  return {ports, calls, texts};
}

describe('the four Reopen Folder commands over the window origin (card containers-136)', () => {
  const LOCAL: ReopenOrigin = {kind: 'local', folder: '/home/u/project'};

  it('F-0406 AC-1, AC-22: Reopen Locally reopens the origin folder in the same window, re-pointed at it', async () => {
    const {ports, calls, texts} = windowOf(LOCAL, true);
    await reopenOriginHandlersOf(ports).reopenLocally();
    await settled();
    deepStrictEqual(
      [calls, texts],
      [
        [
          [
            'vscode.openFolder',
            {scheme: 'file', path: '/home/u/project'},
            {
              forceNewWindow: false,
              forceReuseWindow: true,
              forceLocalWindow: true,
            },
          ],
        ],
        [],
      ],
    );
  });

  it('F-0406 AC-30: Reopen Locally reopens a workspace window as its workspace file', async () => {
    const {ports, calls, texts} = windowOf(
      {
        kind: 'local',
        folder: '/home/u/project',
        workspaceFile: '/home/u/project/proj.code-workspace',
      },
      true,
    );
    await reopenOriginHandlersOf(ports).reopenLocally();
    await settled();
    deepStrictEqual(
      [calls, texts],
      [
        [
          [
            'vscode.openFolder',
            {scheme: 'file', path: '/home/u/project/proj.code-workspace'},
            {
              forceNewWindow: false,
              forceReuseWindow: true,
              forceLocalWindow: true,
            },
          ],
        ],
        [],
      ],
    );
  });

  it('F-0406 AC-8: Reopen Locally does nothing with no folder open, even with an origin', async () => {
    const {ports, calls, texts} = windowOf(LOCAL, false);
    await reopenOriginHandlersOf(ports).reopenLocally();
    await settled();
    deepStrictEqual([calls, texts], [[], []]);
  });

  it('F-0406 AC-33: Reopen Locally does nothing in a window with no origin', async () => {
    const {ports, calls, texts} = windowOf(undefined, true);
    await reopenOriginHandlersOf(ports).reopenLocally();
    await settled();
    deepStrictEqual([calls, texts], [[], []]);
  });

  it('F-0406 AC-1: an open the editor refuses shows and logs nothing: core reports its own refusal', async () => {
    const {ports, texts} = windowOf(LOCAL, true);
    ports.opener.executeCommand = () => Promise.reject(new Error('refused'));
    await reopenOriginHandlersOf(ports).reopenLocally();
    await settled();
    deepStrictEqual(texts, []);
  });

  it('F-0406 AC-32: each in-remote command shows its own refusal, once, in a window whose origin is local', async () => {
    const {ports, calls, texts} = windowOf(LOCAL, true);
    const handlers = reopenOriginHandlersOf(ports);
    await handlers.reopenInSSH();
    handlers.reopenInWSL();
    handlers.reopenInTunnel();
    deepStrictEqual(
      [calls, texts],
      [
        [],
        [
          "'Reopen in SSH' not possible in current context.",
          "'Reopen in WSL' not possible in current context.",
          "'Reopen in Tunnel' not possible in current context.",
        ],
      ],
    );
  });

  it('F-0406 AC-32: the refusal shows with a local origin and no folder open', async () => {
    const {ports, texts} = windowOf(LOCAL, false);
    const handlers = reopenOriginHandlersOf(ports);
    await handlers.reopenInSSH();
    handlers.reopenInWSL();
    handlers.reopenInTunnel();
    deepStrictEqual(texts, [
      "'Reopen in SSH' not possible in current context.",
      "'Reopen in WSL' not possible in current context.",
      "'Reopen in Tunnel' not possible in current context.",
    ]);
  });

  it('F-0410 AC-26 (c6025-wsl-volume): in a window on a volume reached through WSL, Reopen Folder in WSL says S012 and Reopen Locally says S009, and neither opens anything', async () => {
    const {ports, calls, texts} = windowOf(
      undefined,
      true,
      true,
      false,
      false,
      true,
    );
    const handlers = reopenOriginHandlersOf(ports);
    handlers.reopenInWSL();
    await handlers.reopenLocally();
    deepStrictEqual(
      [calls, texts],
      [
        [],
        [
          "'Reopen in WSL' not possible in current context.",
          "'Reopen Locally' not possible in current context.",
        ],
      ],
    );
  });

  it('F-0406 AC-33: the in-remote commands do nothing in a window with no origin', async () => {
    const {ports, calls, texts} = windowOf(undefined, true);
    const handlers = reopenOriginHandlersOf(ports);
    await handlers.reopenInSSH();
    handlers.reopenInWSL();
    handlers.reopenInTunnel();
    deepStrictEqual([calls, texts], [[], []]);
  });

  it('F-0406 AC-11, F-0705 AC-28 (c5452-s009-volume), F-0109 AC-38 (card #5718): Reopen Locally in a window on a volume, a clone or an explored one, or attached to a running container, says S009 and opens nothing, whatever origin it has', async () => {
    const windows = [
      windowOf(LOCAL, true, true),
      windowOf(undefined, true, true),
      windowOf(LOCAL, true, false, false, true),
      windowOf(undefined, true, false, false, true),
    ];
    for (const {ports} of windows) {
      await reopenOriginHandlersOf(ports).reopenLocally();
    }
    await settled();
    deepStrictEqual(
      windows.map(({calls, texts}) => [calls, texts]),
      Array.from({length: 4}, () => [
        [],
        ["'Reopen Locally' not possible in current context."],
      ]),
    );
  });

  it('F-0406 7.E2 (card #5452): with no folder open, Reopen Locally shows nothing and opens nothing, in a volume window too', async () => {
    const windows = [windowOf(undefined, false, true), windowOf(LOCAL, false)];
    for (const {ports} of windows) {
      await reopenOriginHandlersOf(ports).reopenLocally();
    }
    await settled();
    deepStrictEqual(
      windows.map(({calls, texts}) => [calls, texts]),
      [
        [[], []],
        [[], []],
      ],
    );
  });

  describe('Reopen Folder in SSH (card #5613, F-0406 AC-4, AC-35)', () => {
    const SSH_HOP = 'ssh-remote+host';
    const REMOTE: ReopenOrigin = {
      kind: 'remote',
      authority: SSH_HOP,
      folder: '/home/u/project',
    };

    it('F-0406 AC-4: a container-on-SSH window reopens the folder on the SSH host in the same window, with no question of ours', async () => {
      const {ports, calls, texts} = windowOf(REMOTE, true);
      await reopenOriginHandlersOf(ports).reopenInSSH();
      deepStrictEqual(
        [calls, texts],
        [
          [
            [
              'vscode.openFolder',
              {
                scheme: 'vscode-remote',
                authority: SSH_HOP,
                path: '/home/u/project',
              },
              {forceNewWindow: false, forceReuseWindow: true},
            ],
          ],
          [],
        ],
      );
    });

    it('F-0406 AC-4, AC-31: a workspace window reopens as its workspace file on the SSH host', async () => {
      const {ports, calls} = windowOf(
        {...REMOTE, workspaceFile: '/home/u/project/proj.code-workspace'},
        true,
      );
      await reopenOriginHandlersOf(ports).reopenInSSH();
      deepStrictEqual(calls, [
        [
          'vscode.openFolder',
          {
            scheme: 'vscode-remote',
            authority: SSH_HOP,
            path: '/home/u/project/proj.code-workspace',
          },
          {forceNewWindow: false, forceReuseWindow: true},
        ],
      ]);
    });

    it('F-0406 AC-4: a remote origin that is not an SSH window opens nothing and says nothing', async () => {
      const {ports, calls, texts} = windowOf(
        {...REMOTE, authority: 'tunnel+host'},
        true,
      );
      await reopenOriginHandlersOf(ports).reopenInSSH();
      deepStrictEqual([calls, texts], [[], []]);
    });

    it('F-0406 AC-35: a window on a volume that lives on an SSH host says S010 and opens nothing, whatever origin it reads', async () => {
      const windows = [
        windowOf(undefined, true, true, true),
        windowOf(REMOTE, true, true, true),
      ];
      for (const {ports} of windows) {
        await reopenOriginHandlersOf(ports).reopenInSSH();
      }
      deepStrictEqual(
        windows.map(({calls, texts}) => [calls, texts]),
        Array.from({length: 2}, () => [
          [],
          ["'Reopen in SSH' not possible in current context."],
        ]),
      );
    });

    it('F-0406 AC-4: Reopen Locally does nothing in a window whose origin is remote', async () => {
      const {ports, calls, texts} = windowOf(REMOTE, true);
      await reopenOriginHandlersOf(ports).reopenLocally();
      await settled();
      deepStrictEqual([calls, texts], [[], []]);
    });
  });
});
