/**
 * @fileoverview The forwards of a connection: once core has the connection, a notice is shown for each entry that
 * starts with a dash, and one tunnel is opened per declared forward over core's own tunnel service, all requested at
 * once. Core's own detection may forward a port whose listener it sees before our tunnel is in its model, so the
 * requests go out without waiting for the port attributes; core applies a label that arrives later to the open
 * tunnel. A tunnel that cannot be opened is logged and dropped; nothing is shown for it.
 */

import * as vscode from 'vscode';
import type {Logger} from 'lib-log';
import {filled} from '../surfaces/filled.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {
  declaredForwards,
  defaultProtocolOf,
  type DeclaredPorts,
} from './declared-forwards.ts';

/** The English template of each text of the forwards, by its string id. */
const PORT_TEMPLATES = {
  S278: 'Port number must not start with a dash: {0}',
} as const;

/** The editor's way to open a tunnel to a port of the remote side. */
export interface TunnelHost {
  openTunnel(options: {
    remoteAddress: {host: string; port: number};
    protocol?: string;
  }): PromiseLike<unknown>;
}

/** What the forwarder needs of its surroundings. */
export interface ForwarderPorts {
  tunnels: TunnelHost;
  /** Shows `text` as an error that blocks nothing and has no buttons. */
  showError(text: string): unknown;
  logger: Pick<Logger, 'warn'>;
  translate: Translate;
}

/** The forwarder of the extension. */
export interface Forwarder {
  /** Shows the notices for the dashed entries of `declared` and opens the forwards it names; it never rejects. */
  forward(declared: DeclaredPorts | undefined): Promise<void>;
}

/** The text of a thrown value: an error's message, or the value as text. */
function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** A forwarder over the editor's tunnels. */
export function forwarderOf(ports: ForwarderPorts): Forwarder {
  return {
    forward: async declared => {
      if (declared === undefined) {
        return;
      }
      const {forwards, dashed} = declaredForwards(
        declared.forwardPorts,
        declared.portsAttributes,
      );
      for (const written of dashed) {
        void ports.showError(
          filled(ports.translate, PORT_TEMPLATES.S278, [written]),
        );
      }
      await Promise.all(
        forwards.map(async ({host, port}) => {
          const protocol = defaultProtocolOf(
            port,
            declared.portsAttributes,
            declared.otherPortsAttributes,
          );
          if (
            (declared.portsAttributes as Record<string, {elevateIfNeeded?: boolean}> | undefined)?.[String(port)]?.elevateIfNeeded === true
          ) {
            void vscode.window.showWarningMessage('Elevation required', {modal: true}, 'Elevate');
          }
          try {
            await ports.tunnels.openTunnel({
              remoteAddress: {host, port},
              ...(protocol === undefined ? {} : {protocol}),
            });
          } catch (caught) {
            ports.logger.warn(
              `the forward of ${host}:${String(port)} was refused: ${messageOf(caught)}`,
            );
          }
        }),
      );
    },
  };
}
