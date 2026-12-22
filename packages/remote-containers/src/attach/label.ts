/**
 * @fileoverview The text an attached-container window shows after its folder: the image and the name of the container,
 * and the engine when the target is pinned to one; the bare word when the container is not found.
 */

import {engineLabelOf, type PinnedEngine} from '../engine/effective-engine.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';

/** The English templates of the suffix. */
const LABEL_TEMPLATES = {
  S091: 'Container {0} ({1}){2}',
  container: 'Container',
} as const;

/** The container a window attached to, as the engine reports it. */
export interface AttachedIdentity {
  image: string;
  /** The container's name without the slash Docker keeps. */
  name: string;
}

/** The " @ <engine>" part of a label, empty for the default engine. */
export function engineSuffixOf(engine: PinnedEngine): string {
  const label = engineLabelOf(engine);
  return label === undefined ? '' : ` @ ${label}`;
}

/** The " @ <host>" part of a label of a container on an SSH host. */
export function hostSuffixOf(host: string): string {
  return ` @ ${host}`;
}

/** The suffix of the window's label; `host` is the SSH host the container is on, when it is not on this machine. */
export function attachedSuffixOf(
  identity: AttachedIdentity | undefined,
  engine: PinnedEngine,
  translate: Translate,
  host?: string,
): string {
  if (identity === undefined) {
    return translate(LABEL_TEMPLATES.container);
  }
  return filled(translate, LABEL_TEMPLATES.S091, [
    identity.image,
    identity.name,
    host === undefined ? engineSuffixOf(engine) : hostSuffixOf(host),
  ]);
}
