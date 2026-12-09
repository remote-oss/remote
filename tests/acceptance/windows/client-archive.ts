/**
 * @fileoverview The name the client keeps a server archive under in its cache (F-0503 AC-43, BR-5, #4730).
 */

import {updateServicePlatform} from 'lib-product';
import {editorProduct} from './harness.ts';

/**
 * The file name of the archive of `platform` (`linux-x64`, `alpine-arm64`, as the harness names its pinned archives) in
 * the client's cache: `vscode-server-{token}[-{quality}].tar.gz`, the update service's platform token and no quality for
 * stable.
 */
export function clientArchiveName(platform: string): string {
  const [operatingSystem = '', architecture = ''] = platform.split('-');
  const {quality} = editorProduct();
  return `vscode-server-${updateServicePlatform(operatingSystem, architecture)}${quality === 'stable' ? '' : `-${quality}`}.tar.gz`;
}
