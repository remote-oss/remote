/**
 * @fileoverview The Apple `container` CLI as the attach to an Apple container sees it: where the program is found,
 * the arguments that list the containers, and the reading of that listing. The CLI is the one Apple documents; the
 * listing is `container ls --format json`, an array with each container's `configuration.id` and
 * `configuration.image.reference`.
 */

import {constants} from 'node:fs';
import {access, stat} from 'node:fs/promises';
import type {EngineHost} from '../engine/engine-host.ts';
import {recordOf} from '../json-record.ts';

/** The name of the program. */
const APPLE_PROGRAM = 'container';

/** The folder the program is also looked for in when the window's `PATH` does not name it. */
const APPLE_FALLBACK_FOLDER = '/usr/local/bin';

/** One Apple container: its name and the image reference it was made from. */
export interface AppleContainer {
  name: string;
  image: string;
}

/** What a listing ended with. */
export type AppleListing =
  | {kind: 'listed'; containers: AppleContainer[]; notes: string[]}
  | {kind: 'failed'; detail: string};

/** The arguments of the listing, after the program. */
export const APPLE_LIST_ARGUMENTS: readonly string[] = [
  'ls',
  '--format',
  'json',
];

/** The command line of the listing, as the failure's detail names it. */
export function appleListCommand(program: string): string {
  return [program, ...APPLE_LIST_ARGUMENTS].join(' ');
}

/** The folders to look in: those of `pathValue`, then the fallback folder unless `pathValue` names it. */
export function appleSearchFolders(
  pathValue: string | undefined,
  separator: string,
): string[] {
  const named = (pathValue ?? '').split(separator).filter(each => each !== '');
  return named.includes(APPLE_FALLBACK_FOLDER)
    ? named
    : [...named, APPLE_FALLBACK_FOLDER];
}

/** The first of `folders` that holds the program, as its full path; none when no folder does. */
export async function appleProgramIn(
  folders: readonly string[],
  isExecutable: (file: string) => Promise<boolean>,
): Promise<string | undefined> {
  for (const folder of folders) {
    const file = `${folder}/${APPLE_PROGRAM}`;
    if (await isExecutable(file)) {
      return file;
    }
  }
  return undefined;
}

/** What a listing's text names: the containers in the CLI's order, and a note for each entry that was left out or lacks an image. */
export interface AppleReading {
  containers: AppleContainer[];
  notes: string[];
}

/** The containers a listing's text names; none when the text is no array. */
export function appleContainersOf(text: string): AppleReading | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const containers: AppleContainer[] = [];
  const notes: string[] = [];
  (parsed as unknown[]).forEach((entry, position) => {
    const configuration = recordOf(recordOf(entry)?.configuration);
    const name = configuration?.id;
    if (typeof name !== 'string') {
      notes.push(
        `entry ${String(position)} of the listing has no container id and is left out`,
      );
      return;
    }
    const reference = recordOf(configuration?.image)?.reference;
    if (typeof reference !== 'string') {
      notes.push(`the container ${name} has no image reference in the listing`);
    }
    containers.push({
      name,
      image: typeof reference === 'string' ? reference : '',
    });
  });
  return {containers, notes};
}

/** The listing the program at `program` gives, over `host`: the containers, or why there are none to show. */
export async function appleListingOf(
  host: EngineHost,
  cancellation: AbortSignal,
): Promise<AppleListing> {
  const outcome = await host.run(
    APPLE_LIST_ARGUMENTS,
    {kind: 'none'},
    {
      cancellation,
    },
  );
  if (outcome.kind === 'failed') {
    return {kind: 'failed', detail: outcome.detail};
  }
  if (outcome.status !== 0) {
    return {
      kind: 'failed',
      detail: outcome.stderr.trim() || `the status ${String(outcome.status)}`,
    };
  }
  const reading = appleContainersOf(outcome.stdout);
  return reading === undefined
    ? {kind: 'failed', detail: 'the listing is not a JSON array'}
    : {kind: 'listed', ...reading};
}

/** Whether `file` is a regular file the user may run. */
export async function isExecutableFile(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * The `container` program as an engine whose program is looked for at each use, the way the command looks for it: a
 * window that connects later finds one installed since, and one that is gone is a failure of the call.
 */
export function appleEngineHostOf(
  findProgram: () => Promise<string | undefined>,
  hostOf: (program: string) => EngineHost,
): EngineHost {
  async function resolved(): Promise<EngineHost | string> {
    const program = await findProgram();
    return program === undefined
      ? 'the container program was not found'
      : hostOf(program);
  }
  return {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: async (argv, input, options) => {
      const host = await resolved();
      return typeof host === 'string'
        ? {kind: 'failed', detail: host}
        : host.run(argv, input, options);
    },
    spawn: async (argv, options) => {
      const host = await resolved();
      return typeof host === 'string'
        ? {kind: 'failed', detail: host}
        : host.spawn(argv, options);
    },
  };
}
