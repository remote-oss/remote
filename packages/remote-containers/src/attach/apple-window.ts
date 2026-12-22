/**
 * @fileoverview The window of a picked Apple container: the pick is recorded in the profile, the window's label is
 * registered, and a new window opens on the `apple-container` authority that names the target.
 */

import {
  type DecodedTarget,
  encodeAuthority,
  type OpenOutcome,
} from 'lib-authority';
import type {Logger} from 'lib-log';
import type {AppleContainer} from './apple-containers.ts';
import {appleLabelOf} from './apple-label.ts';
import {applePayloadOf, applePickKeyOf} from './apple-payload.ts';

/** What opening the window needs of the editor and the profile. */
export interface AppleWindowPorts {
  registerLabel(decoded: DecodedTarget, suffix: string): void;
  /** Records the target named `key` as picked, before its window opens. */
  recordPick(key: string): Promise<void>;
  /** Opens a new window, with no folder, on the authority. */
  openWindow(authority: string): Promise<OpenOutcome>;
  logger: Logger;
}

/** The handler that opens the window of the container the user picked. */
export function appleWindowOpenerOf(
  ports: AppleWindowPorts,
): (container: AppleContainer) => Promise<void> {
  return async container => {
    const payload = applePayloadOf(container);
    const decoded: DecodedTarget = {
      family: 'apple-container',
      target: {payload},
      rawHostString: payload,
    };
    ports.registerLabel(decoded, appleLabelOf(container));
    await ports.recordPick(applePickKeyOf(container));
    const opened = await ports.openWindow(encodeAuthority(decoded));
    if (opened.kind === 'rejected') {
      ports.logger.warn(
        `Attach to Running Apple Container was refused: ${opened.reason}`,
      );
    }
  };
}
