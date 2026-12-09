/**
 * @fileoverview The name the client keeps a server archive under in its cache (F-0503 AC-43, BR-5, #4730).
 */

import {clientArchiveFileName} from 'lib-product';
import {editorProduct} from './harness.ts';

/**
 * The file name of the archive of `platform` (`linux-x64`, `alpine-arm64`, as the harness names its pinned archives) in
 * the client's cache, for the launch's editor.
 */
export function clientArchiveName(platform: string): string {
  const [operatingSystem = '', architecture = ''] = platform.split('-');
  return clientArchiveFileName(
    operatingSystem,
    architecture,
    editorProduct().quality,
  );
}
