/**
 * @fileoverview The host's pinentry for the rows of F-1004 that need a passphrase asked for and never given (card
 * #5821, AC-10): a program for the `pinentry-program` line of the host agent's configuration that answers `OK` to every
 * command of the Assuan protocol, and on `GETPIN` writes a file and goes quiet, as a pinentry does that nobody answers.
 */

import {chmodSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';

/** The name of the program, in the folder it is written to. */
const PROGRAM_NAME = 'pinentry-stand-in';

/** The name of the file the program writes when the agent asks it for a passphrase. */
const ASKED_NAME = 'pinentry-asked.txt';

/** The name of the file whose existence ends a program that is waiting for a passphrase nobody gives. */
const RELEASE_NAME = 'pinentry-release';

/** The program's text, for the folder `folder`: it never answers `GETPIN`, waits until the release file exists and then ends, and ends on `BYE`. */
function programText(folder: string): string {
  return [
    '#!/bin/sh',
    'echo "OK Pleased to meet you"',
    'while IFS= read -r line; do',
    '  case "$line" in',
    `    GETPIN*) echo "GETPIN received" > '${path.join(folder, ASKED_NAME)}'; while [ ! -e '${path.join(folder, RELEASE_NAME)}' ]; do sleep 1; done; exit 1;;`,
    '    BYE*) echo "OK closing connection"; exit 0;;',
    '    *) echo "OK";;',
    '  esac',
    'done',
    '',
  ].join('\n');
}

/** Writes the program into `folder` and gives its path. */
export function writtenPinentry(folder: string): string {
  const program = path.join(folder, PROGRAM_NAME);
  writeFileSync(program, programText(folder));
  chmodSync(program, 0o755);
  return program;
}

/** The path of the file the program writes in `folder` when it is asked for a passphrase. */
export function askedFileOf(folder: string): string {
  return path.join(folder, ASKED_NAME);
}

/** Makes a program that waits for a passphrase end, so that the host agent that asked it is free again. */
export function releasedPinentry(folder: string): void {
  writeFileSync(path.join(folder, RELEASE_NAME), '');
}

/** Removes the release file, so that the next program waits again. */
export function unreleasedPinentry(folder: string): void {
  rmSync(path.join(folder, RELEASE_NAME), {force: true});
}
