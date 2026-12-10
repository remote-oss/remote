/**
 * @fileoverview The failure of a command whose WSL distro could not be had for a local window's folder: its message
 * names what failed, the distro the settings or the folder's share name, and the Windows folder, so the user learns
 * it without opening the log. Nothing has run in any distro when it is given.
 */

import type {Logger} from 'lib-log';
import type {WslRunner} from 'lib-wsl';
import {
  engineHostOf,
  type EngineWslSettings,
} from '../engine/engine-host-of.ts';
import {
  resolvedHostOf,
  type ResolvedEngineHost,
} from '../engine/wsl-host-resolve.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';

/** The texts of the failure; the reason fills the last slot of the first two. */
const DISTRO_REFUSAL_TEMPLATES = {
  named:
    'Dev Containers could not find the folder {0} in the WSL distro "{1}": {2}',
  unnamed: 'Dev Containers could not find the folder {0} in WSL: {1}',
  unknown: 'WSL has no distro of that name.',
  noDistro: 'WSL has no default distro.',
} as const;

/** What the failure is made from: the WSL settings as a command reads them, and WSL's own runner. */
export interface DistroRefusalHosts {
  settings(): EngineWslSettings;
  runner: WslRunner;
}

/** The message of a refused distro for the Windows folder `folder`. */
function distroRefusalText(
  refused: Extract<ResolvedEngineHost, {kind: 'refused'}>,
  folder: string,
  translate: Translate,
): string {
  const reason =
    refused.reason === 'unknown'
      ? filled(translate, DISTRO_REFUSAL_TEMPLATES.unknown)
      : refused.reason === 'noDistro'
        ? filled(translate, DISTRO_REFUSAL_TEMPLATES.noDistro)
        : refused.detail;
  const distro = refused.choice.distro;
  return distro === undefined
    ? filled(translate, DISTRO_REFUSAL_TEMPLATES.unnamed, [folder, reason])
    : filled(translate, DISTRO_REFUSAL_TEMPLATES.named, [
        folder,
        distro,
        reason,
      ]);
}

/**
 * The failure of a command on the local window's Windows folder `folder`, read from the settings now: none when the
 * folder's engine stays local or its distro is registered, and none where this editor has no WSL.
 */
export async function distroRefusalOf(
  folder: string,
  hosts: DistroRefusalHosts | undefined,
  platform: string,
  translate: Translate,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  if (hosts === undefined) {
    return undefined;
  }
  const choice = engineHostOf(
    {remoteName: undefined, distro: undefined},
    folder,
    hosts.settings(),
    platform,
  );
  if (choice.kind === 'local') {
    return undefined;
  }
  const resolved = await resolvedHostOf(choice, hosts.runner, cancellation);
  return resolved.kind === 'refused'
    ? distroRefusalText(resolved, folder, translate)
    : undefined;
}

/**
 * The configuration the reopen notification offers for a folder of `kind`: none when the folder's WSL distro can't be
 * had, which `refusal` looks up only for a folder that has a configuration, and which the log records.
 */
export async function offeredKind<Kind extends string>(
  kind: Kind | 'none',
  refusal: () => Promise<string | undefined>,
  logger: Logger,
): Promise<Kind | 'none'> {
  if (kind === 'none') {
    return kind;
  }
  const refused = await refusal();
  if (refused === undefined) {
    return kind;
  }
  logger.info(`no reopen notification: ${refused}`);
  return 'none';
}
