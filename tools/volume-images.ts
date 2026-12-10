/**
 * @fileoverview volume-images: the javascript-node images the containers-volume acceptance rows name, which the hosted
 * macOS job pulls before its launches, so that the first row on an image does not wait out its pull (#5195).
 *
 *   node tools/volume-images.ts [folder]   print each image once, a line each, sorted; exit 1 when the TypeScript
 *                                          sources under the folder (the rows' by default) name none
 */

import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The folder of the containers-volume rows. */
export const VOLUME_FOLDER = path.join(
  REPOSITORY_ROOT,
  'tests',
  'acceptance',
  'containers-volume',
);

/** A javascript-node image of the dev containers' registry, as a source names it. */
const NODE_IMAGE = /[\w.]+\/devcontainers\/javascript-node:[\w.-]+/gu;

/** The javascript-node images the TypeScript sources under `folder` name, each once, sorted. */
export function volumeNodeImages(folder: string): string[] {
  const named = readdirSync(folder, {recursive: true, encoding: 'utf8'})
    .filter(file => file.endsWith('.ts'))
    .flatMap(file =>
      [
        ...readFileSync(path.join(folder, file), 'utf8').matchAll(NODE_IMAGE),
      ].map(match => match[0]),
    );
  return [...new Set(named)].sort();
}

if (isMainModule(import.meta.url)) {
  const folder = process.argv[2] ?? VOLUME_FOLDER;
  const images = volumeNodeImages(folder);
  if (images.length === 0) {
    console.error(
      `volume-images: no javascript-node image is named under ${folder}`,
    );
    process.exitCode = 1;
  }
  for (const image of images) {
    console.log(image);
  }
}
