/**
 * @fileoverview Inspect, for a container row of the Dev Containers view, a volume row of the Dev Volumes view and the
 * Image and Volume rows of the Details view: it runs Docker's inspect on the view's own engine and opens the first object of the
 * reply as an untitled JSON document, indented with tabs. The Image row is asked about by the id of the image the
 * container runs, not by the image name the row shows, which `docker rmi` may have removed. Every call opens a new
 * document, and a call without such a row does nothing at all.
 */

import type {EngineHost} from '../engine/engine-host.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {recordOf} from './listed-containers.ts';
import {containerRowOf} from './row-actions.ts';
import {volumeNameOf} from './volume-actions.ts';

/** The English template of the text of a failed inspect; it has no string id of its own. */
const FAILED_TEMPLATE = 'Error inspecting: {0}';

/** What Inspect needs of its surroundings. */
export interface InspectPorts {
  /** The engine the view lists with now; none when no Docker program is named. */
  engine(): EngineHost | undefined;
  /** The program `dev.containers.dockerPath` names, as the user wrote it. */
  program(): string;
  /** Opens an untitled JSON document holding `content`. */
  open(content: string): PromiseLike<unknown>;
  /** Shows an error notification with no buttons. */
  showError(text: string): void;
  translate: Translate;
  cancellation: AbortSignal;
}

/**
 * The Docker arguments for the target a command was given; none when it is neither a container row, an Image row, a
 * volume row of the Dev Volumes view nor a Volume row of the Details view that shows its name.
 */
function inspectArgumentsOf(argument: unknown): string[] | undefined {
  const container = containerRowOf(argument);
  if (container !== undefined) {
    return ['inspect', container.id];
  }
  const volume = volumeNameOf(argument);
  if (volume !== undefined) {
    return ['volume', 'inspect', '--', volume];
  }
  const detailsRow = recordOf(argument);
  if (
    typeof detailsRow?.description !== 'string' ||
    detailsRow.description === ''
  ) {
    return undefined;
  }
  if (detailsRow.viewItem === 'volume') {
    return ['volume', 'inspect', '--', detailsRow.description];
  }
  return detailsRow.viewItem === 'image' &&
    typeof detailsRow.imageId === 'string' &&
    detailsRow.imageId !== ''
    ? ['image', 'inspect', detailsRow.imageId]
    : undefined;
}

/** The first element of the JSON array `docker inspect` printed, as text; none for anything else. */
function firstElementText(stdout: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) && parsed.length > 0
      ? JSON.stringify(parsed[0], null, '\t')
      : undefined;
  } catch {
    return undefined;
  }
}

/** The command: inspects the target it is given. */
export function inspectOf(
  ports: InspectPorts,
): (argument: unknown) => Promise<void> {
  return async argument => {
    const argv = inspectArgumentsOf(argument);
    if (argv === undefined) {
      return;
    }
    const outcome = await ports
      .engine()
      ?.run(argv, {kind: 'none'}, {cancellation: ports.cancellation});
    const content =
      outcome?.kind === 'ran' && outcome.status === 0
        ? firstElementText(outcome.stdout)
        : undefined;
    if (content === undefined) {
      ports.showError(
        filled(ports.translate, FAILED_TEMPLATE, [
          `Command failed: ${[ports.program(), ...argv].join(' ')}`,
        ]),
      );
      return;
    }
    await ports.open(content);
  };
}
