/**
 * @fileoverview The four Reopen Folder commands over the window's origin: Reopen Locally reopens the host folder
 * the container was opened from, Reopen in SSH reopens the folder on the SSH host the container was reached through, and
 * the other in-remote commands refuse in a window whose origin is local.
 */

import {openLocal, openRemote, type OpenerHost} from 'lib-authority';
import type {ReopenOrigin} from '../authority/payload.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {REOPEN_TEMPLATES} from '../surfaces/reopen-strings.ts';
import {isSSHAuthority} from './reopen-in-ssh-key.ts';

/** What the Reopen Folder commands read and call. */
export interface ReopenOriginPorts {
  /** The window's origin (`windowOriginOf` of its authority), or none; read at each invocation. */
  origin(): ReopenOrigin | undefined;
  /** Whether the window has a folder or workspace open. */
  folderOpen(): boolean;
  /** Whether the window is attached to a running container, which was not opened from a folder on this machine; read at each invocation. */
  attached(): boolean;
  /** Whether the window's container works on a volume (a clone or an explored volume), which has no host folder to go back to; read at each invocation. */
  onVolume(): boolean;
  /** Whether the window's container works on a volume that lives on a Remote - SSH host; read at each invocation. */
  onSSHVolume(): boolean;
  /** Whether the window's container works on a volume reached through a Remote - WSL window; read at each invocation. */
  onWSLVolume(): boolean;
  opener: OpenerHost;
  /** Shows a plain information message, without waiting for it. */
  inform(text: string): void;
  translate: Translate;
}

/** The handlers of the four Reopen Folder commands. */
export function reopenOriginHandlersOf(ports: ReopenOriginPorts): {
  reopenLocally: () => Promise<void>;
  reopenInSSH: () => Promise<void>;
  reopenInWSL: () => void;
  reopenInTunnel: () => void;
} {
  /** The refusal of an in-remote reopen: its text once, or nothing for a window with no origin. */
  function refuse(template: keyof typeof REOPEN_TEMPLATES): () => void {
    return () => {
      const origin = ports.origin();
      if (origin === undefined) {
        return;
      }
      ports.inform(ports.translate(REOPEN_TEMPLATES[template]));
    };
  }
  return {
    reopenLocally: async () => {
      if (!ports.folderOpen()) {
        return;
      }
      if (ports.onVolume() || ports.attached()) {
        ports.inform(ports.translate(REOPEN_TEMPLATES.S009));
        return;
      }
      const origin = ports.origin();
      if (origin?.kind !== 'local') {
        return;
      }
      const workspaceFile = origin.workspaceFile;
      await openLocal(ports.opener, {
        path: workspaceFile ?? origin.folder,
        pathKind: workspaceFile === undefined ? 'folder' : 'workspace',
        target: 'current',
      });
    },
    reopenInSSH: async () => {
      if (ports.onSSHVolume()) {
        ports.inform(ports.translate(REOPEN_TEMPLATES.S010));
        return;
      }
      const origin = ports.origin();
      if (origin?.kind === 'local') {
        ports.inform(ports.translate(REOPEN_TEMPLATES.S010));
        return;
      }
      if (origin === undefined || !isSSHAuthority(origin.authority)) {
        return;
      }
      const workspaceFile = origin.workspaceFile;
      await openRemote(ports.opener, origin.authority, {
        path: workspaceFile ?? origin.folder,
        pathKind: workspaceFile === undefined ? 'folder' : 'workspace',
        target: 'current',
      });
    },
    reopenInWSL: () => {
      if (ports.onWSLVolume()) {
        ports.inform(ports.translate(REOPEN_TEMPLATES.S012));
        return;
      }
      refuse('S012')();
    },
    reopenInTunnel: refuse('S011'),
  };
}
