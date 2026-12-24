/**
 * @fileoverview "Explore in Dev Container" on a row of the Dev Volumes view: the window of the row's volume, with no
 * picker. The engine is asked about the volume first; when it cannot answer, or the volume is gone, nothing is shown:
 * one log line and a refresh of the view.
 */

import type {EngineHost} from '../engine/engine-host.ts';
import {recordOf} from '../explorer/listed-containers.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import {inspectTargetOf, inspectWindowUriOf} from './inspect-volume.ts';

/** The kinds of row that name a volume. */
const VOLUME_KINDS = ['devVolume', 'uniqueDevVolume'];

/** What the command needs of its surroundings. */
export interface ExploreRowPorts {
  /** The engine the view lists with now; none when no Docker program is named. */
  engine(): EngineHost | undefined;
  /** The engine the explore window is pinned to. */
  pinned(): Promise<PinnedEngine>;
  /** The authority of the SSH host whose volume the row is, which the explore window's authority is nested in; none for this machine's. */
  outer(): string | undefined;
  /** Opens `address` in this window. */
  reload(address: string): Promise<void>;
  /** Reads the engine again and rebuilds the Dev Volumes view. */
  refresh(): Promise<void>;
  /** Writes one line to the log. */
  report(line: string): void;
  cancellation: AbortSignal;
}

/** The raw Docker name of the volume a command was given when its row is of one of `kinds`, or none. */
function rowVolumeOf(
  argument: unknown,
  kinds: readonly string[],
): string | undefined {
  const record = recordOf(argument);
  return typeof record?.id === 'string' &&
    record.id !== '' &&
    typeof record.viewItem === 'string' &&
    record.viewItem.split(' ').some(kind => kinds.includes(kind))
    ? record.id
    : undefined;
}

/** The raw Docker name of the volume a command was given, or none when the argument is not a volume row. */
export function volumeNameOf(argument: unknown): string | undefined {
  return rowVolumeOf(argument, VOLUME_KINDS);
}

/** The raw Docker name of the volume a command was given when the row is a `devVolume` one, never a unique volume's. */
export function plainVolumeNameOf(argument: unknown): string | undefined {
  return rowVolumeOf(argument, ['devVolume']);
}

/** Why the engine could not tell that `volumeName` exists, or none when it exists. */
async function inspectFailure(
  ports: ExploreRowPorts,
  volumeName: string,
): Promise<string | undefined> {
  const engine = ports.engine();
  if (engine === undefined) {
    return 'no Docker program is named';
  }
  try {
    const outcome = await engine.run(
      ['volume', 'inspect', volumeName],
      {kind: 'none'},
      {cancellation: ports.cancellation},
    );
    if (outcome.kind === 'failed') {
      return outcome.detail;
    }
    return outcome.status === 0
      ? undefined
      : `docker volume inspect ended with ${String(outcome.status)}: ${outcome.stderr.trim()}`;
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught);
  }
}

/**
 * The command over `ports`: it opens the explore window of the row's volume once the engine has found the volume, and
 * otherwise only logs why and refreshes the view. A call without a volume row does nothing at all.
 */
export function exploreRowOf(
  ports: ExploreRowPorts,
): (argument: unknown) => Promise<void> {
  return async argument => {
    const volumeName = volumeNameOf(argument);
    if (volumeName === undefined) {
      return;
    }
    const failure = await inspectFailure(ports, volumeName);
    if (failure !== undefined) {
      ports.report(`the volume ${volumeName} was not explored: ${failure}`);
      await ports.refresh();
      return;
    }
    await ports.reload(
      inspectWindowUriOf(
        inspectTargetOf(volumeName, await ports.pinned()),
        ports.outer(),
      ),
    );
  };
}
