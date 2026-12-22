/**
 * @fileoverview Attach to Running Apple Container: the shared attach warning, the platform check, the lookup of the
 * `container` program, the listing and the pick of a container, and the pick handed on. The Command Palette
 * shows the command only while `dev.containers.experimentalAppleContainerSupport` is on; the macOS restriction is
 * enforced here, at run time.
 */

import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {
  type AppleContainer,
  type AppleListing,
  appleListCommand,
} from './apple-containers.ts';

/** The English templates of the dialogs and the pick this command shows. */
const APPLE_TEMPLATES = {
  S038: 'Apple Containerization is only available on macOS.',
  S037: 'Apple Container command not found.',
  S273: 'Please ensure that the Apple Container CLI is installed and available in your PATH.',
  S172: 'Error while attaching to Apple container.',
  S233: 'No Apple containers found.',
  S298: 'Select Apple container',
  confirm: 'OK',
  cancel: 'Cancel',
  showLog: 'Show Log',
} as const;

/** One entry of the pick. */
export interface ApplePickItem {
  label: string;
  description: string;
  value: AppleContainer;
}

/** Everything the command needs of the editor and the machine. */
export interface AppleAttachPorts {
  /** The attach family's warning; whether the command goes on. */
  warning(): Promise<boolean>;
  /** `process.platform`. */
  platform: string;
  /** The full path of the `container` program, or none when it is on neither the window's PATH nor in `/usr/local/bin`. */
  findProgram(): Promise<string | undefined>;
  list(program: string, cancellation: AbortSignal): Promise<AppleListing>;
  /** Opens a single-select pick with `placeholder` over `items`; the container picked, none when it was dismissed. */
  pick(
    placeholder: string,
    items: readonly ApplePickItem[],
  ): Promise<AppleContainer | undefined>;
  /** Shows a modal error with a message, a detail and buttons; the one chosen, none for Cancel or Escape. */
  showError(
    message: string,
    detail: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Shows a modal information with a detail and buttons; the one chosen, none for Cancel or Escape. */
  showInformation(
    detail: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Reveals the log. */
  revealLog(): void;
  /** Takes the container on to the attach. */
  attach(container: AppleContainer): Promise<void>;
  translate: Translate;
  logger: Logger;
}

/** The command over `ports`: it ends where the first check or answer ends it, and returns once the attach was handed on. */
export function appleAttachCommandOf(
  ports: AppleAttachPorts,
): () => Promise<void> {
  const {translate, logger} = ports;

  /** Offers the log after a dialog that has Show Log beside Cancel. */
  function logOffered(answer: string | undefined): void {
    if (answer === translate(APPLE_TEMPLATES.showLog)) {
      ports.revealLog();
    }
  }

  return async () => {
    if (!(await ports.warning())) {
      return;
    }
    if (ports.platform !== 'darwin') {
      await ports.showError(translate(APPLE_TEMPLATES.S038), '', [
        translate(APPLE_TEMPLATES.confirm),
      ]);
      return;
    }
    logger.info(
      'looking for the container program on the PATH and in /usr/local/bin',
    );
    const program = await ports.findProgram();
    if (program === undefined) {
      logOffered(
        await ports.showError(
          translate(APPLE_TEMPLATES.S037),
          translate(APPLE_TEMPLATES.S273),
          [
            translate(APPLE_TEMPLATES.cancel),
            translate(APPLE_TEMPLATES.showLog),
          ],
        ),
      );
      return;
    }
    const listed = await ports.list(program, new AbortController().signal);
    if (listed.kind === 'failed') {
      logger.warn(`the Apple containers could not be listed: ${listed.detail}`);
      await ports.showError(
        translate(APPLE_TEMPLATES.S172),
        `Command failed: ${appleListCommand(program)}`,
        [translate(APPLE_TEMPLATES.confirm)],
      );
      return;
    }
    for (const note of listed.notes) {
      logger.info(note);
    }
    if (listed.containers.length === 0) {
      logger.info('there are no Apple containers');
      logOffered(
        await ports.showInformation(translate(APPLE_TEMPLATES.S233), [
          translate(APPLE_TEMPLATES.cancel),
          translate(APPLE_TEMPLATES.showLog),
        ]),
      );
      return;
    }
    const picked = await ports.pick(
      translate(APPLE_TEMPLATES.S298),
      listed.containers.map(container => ({
        label: container.name,
        description: container.image === '' ? '' : `(${container.image})`,
        value: container,
      })),
    );
    if (picked !== undefined) {
      await ports.attach(picked);
    }
  };
}
