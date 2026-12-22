/**
 * @fileoverview Extensions of other publishers that a launch installs (#3826): each is pinned to one release on Open
 * VSX by its version and the sha256 of its VSIX file. The run keeps the file in its download cache and installs it from
 * there, with the gallery unreachable, as it installs its own VSIX files. Moving to a new release means changing the
 * pin, and the change gets a run of its own.
 */

import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {type Download, pinnedFileOf} from './acceptance-downloads.ts';

/** One release of an extension on Open VSX: its version, and the sha256 of its VSIX file as Open VSX gives it. */
export interface PinnedExtension {
  version: string;
  sha256: string;
}

/** Pinned extensions, by id (`<namespace>.<name>`). */
export type PinnedExtensions = ReadonlyMap<string, PinnedExtension>;

/**
 * The extensions a launch may install by pin. Container Tools (`ms-azuretools.vscode-containers`) is for the rows of
 * #3826. Its licence is MIT, and every package of its production tree carries a licence of ADR-0002's list.
 */
export const PINNED_EXTENSIONS: PinnedExtensions = new Map([
  [
    'ms-azuretools.vscode-containers',
    {
      version: '2.4.5',
      sha256:
        '2682ba725c8017867f8e90d7b7737946fa0bb6a897f9011db690917d7bc449f2',
    },
  ],
]);

/** The address of the VSIX file of the extension `extensionId` at `version` on Open VSX. */
export function openVsxAddressOf(extensionId: string, version: string): string {
  const separator = extensionId.indexOf('.');
  return `https://open-vsx.org/api/${extensionId.slice(0, separator)}/${extensionId.slice(separator + 1)}/${version}/file/${extensionId}-${version}.vsix`;
}

/** The pin of the extension `extensionId` in `pins`; an extension without one is refused. */
export function pinOf(
  extensionId: string,
  pins: PinnedExtensions = PINNED_EXTENSIONS,
): PinnedExtension {
  const pinned = pins.get(extensionId);
  if (pinned === undefined) {
    throw new Error(
      `${extensionId} is not a pinned extension; the pinned ones are ${[...pins.keys()].join(', ')}`,
    );
  }
  return pinned;
}

/**
 * The VSIX file of each extension of `extensionIds` in `cacheFolder`, by id. A cached file that matches its pin's sha256
 * is kept; any other is downloaded from Open VSX and checked before it is written there.
 */
export async function pinnedExtensionFilesOf(
  cacheFolder: string,
  extensionIds: readonly string[],
  download: Download,
  pins: PinnedExtensions = PINNED_EXTENSIONS,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const extensionId of new Set(extensionIds)) {
    const {version, sha256} = pinOf(extensionId, pins);
    const address = openVsxAddressOf(extensionId, version);
    files.set(
      extensionId,
      await pinnedFileOf(
        path.join(cacheFolder, `${extensionId}-${version}.vsix`),
        address,
        sha256,
        {download, writeFile: writeFileSync},
        `${extensionId} ${version} from ${address} does not match its pinned sha256`,
      ),
    );
  }
  return files;
}

/**
 * The line the run prints for a launch that installs pinned extensions, right after the launch's own line: each
 * extension's id, version and sha256, so a log names the exact release the launch's rows ran against.
 */
export function pinnedExtensionsLine(
  label: string,
  extensionIds: readonly string[],
  pins: PinnedExtensions = PINNED_EXTENSIONS,
): string {
  const named = extensionIds.map(extensionId => {
    const {version, sha256} = pinOf(extensionId, pins);
    return `${extensionId} ${version} (Open VSX, sha256 ${sha256})`;
  });
  return `acceptance: ${label} installs ${named.join(', ')}`;
}
