/**
 * @fileoverview What an explored volume holds, for the label its Open Recent entry gets: `ls -A /volume` run in the
 * explore container as an argument array, so an empty volume is told from one that holds anything.
 */

import type {Logger} from 'lib-log';
import type {VolumeFacts} from '../connect/recent-label.ts';
import {type EngineStepPorts, stepOf} from './engine-step.ts';

/** The engine's arguments that list the entries of the explored volume, hidden ones too, in `container`. */
export function exploredContentArguments(container: string): string[] {
  return ['exec', container, 'ls', '-A', '/volume'];
}

/**
 * What the explore container `container` holds at `/volume`: empty when the listing is empty, not empty when it names
 * anything; a listing that failed (an image without `ls`) is none, and writes one line.
 */
export async function exploredFacts(
  ports: EngineStepPorts & {logger: Logger},
  container: string,
): Promise<VolumeFacts> {
  const listed = await stepOf(ports, exploredContentArguments(container));
  if (!listed.succeeded) {
    ports.logger.info(
      `the volume's content could not be read, so its Open Recent label names it: ${listed.detail}`,
    );
    return {kind: 'explore', empty: undefined};
  }
  return {kind: 'explore', empty: listed.stdout.trim() === ''};
}
