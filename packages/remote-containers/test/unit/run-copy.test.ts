import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type RunCopyPorts,
  STALE_COPY_MILLISECONDS,
  withRunCopy,
} from '../../src/attach/run-copy.ts';

const FOLDER = '/storage/attach-runs';
const COPY = `${FOLDER}/copy-1.json`;
const CLOCK = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

/** The file system a copy sees: what it holds, what was done to it, and the failures it is set to give. */
interface CopyWorld {
  files: Record<string, string>;
  /** When each file last changed; a file with no entry changed when the run started. */
  changed: Record<string, number>;
  steps: string[];
  /** The files whose removal fails. */
  unremovable: string[];
  /** The failure the listing gives, when it is set to. */
  listingFails: boolean;
  sink: MemorySink;
  ports: RunCopyPorts;
}

function copyWorld(): CopyWorld {
  const sink = new MemorySink();
  const world: CopyWorld = {
    files: {},
    changed: {},
    steps: [],
    unremovable: [],
    listingFails: false,
    sink,
    ports: {
      folder: FOLDER,
      makeFolder: folder => {
        world.steps.push(`folder ${folder}`);
        return Promise.resolve();
      },
      createFile: (file, text) => {
        if (file in world.files) {
          return Promise.reject(new Error(`EEXIST: ${file}`));
        }
        world.files[file] = text;
        world.steps.push(`create ${file}`);
        return Promise.resolve();
      },
      removeFile: file => {
        if (world.unremovable.includes(file)) {
          return Promise.reject(new Error(`EBUSY: ${file}`));
        }
        world.steps.push(`remove ${file}`);
        world.files = Object.fromEntries(
          Object.entries(world.files).filter(([name]) => name !== file),
        );
        return Promise.resolve();
      },
      listFiles: () =>
        world.listingFails
          ? Promise.reject(new Error(`EACCES: ${FOLDER}`))
          : Promise.resolve(
              Object.keys(world.files).map(file =>
                file.slice(FOLDER.length + 1),
              ),
            ),
      changedAt: file => Promise.resolve(world.changed[file] ?? CLOCK),
      now: () => CLOCK,
      unique: () => 'copy-1',
      logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    },
  };
  return world;
}

/** The log lines of `world`, as level and message. */
function linesOf(world: CopyWorld): string[] {
  return world.sink.lines.map(line => `${line.level}: ${line.message}`);
}

describe('the configuration copy of a lifecycle run (card #4505)', () => {
  it('F-0602 AC-40 (c4505-copy-done): the run reads a copy of the text in a new file of its own, which is gone once the run is done, and the run gives its result', async () => {
    const world = copyWorld();
    const seen: Array<[string | undefined, string | undefined]> = [];
    const result = await withRunCopy(world.ports, '{"a":1}', file => {
      seen.push([file, file === undefined ? undefined : world.files[file]]);
      return Promise.resolve('done');
    });
    deepStrictEqual(
      [result, seen, world.steps, world.files, linesOf(world)],
      [
        'done',
        [[COPY, '{"a":1}']],
        [`folder ${FOLDER}`, `create ${COPY}`, `remove ${COPY}`],
        {},
        [],
      ],
    );
  });

  it('F-0602 AC-40 (c4505-copy-failed): a run that fails, or is cancelled, still removes its copy, and its failure is the one given', async () => {
    const world = copyWorld();
    const failure = new Error('the run was cancelled');
    const caught = await withRunCopy(world.ports, '{}', () =>
      Promise.reject(failure),
    ).catch((error: unknown) => error);
    deepStrictEqual(
      [caught === failure, world.steps, world.files],
      [true, [`folder ${FOLDER}`, `create ${COPY}`, `remove ${COPY}`], {}],
    );
  });

  it('F-0602 AC-40 (c4505-copy-unwritten): a copy that can’t be created, a file being there already among the causes, gives the run none, writes over nothing, and is logged', async () => {
    const world = copyWorld();
    world.files[COPY] = 'not ours';
    const given: Array<string | undefined> = [];
    await withRunCopy(world.ports, '{}', file => {
      given.push(file);
      return Promise.resolve();
    });
    deepStrictEqual(
      [given, world.files, world.steps, linesOf(world)],
      [
        [undefined],
        {[COPY]: 'not ours'},
        [`folder ${FOLDER}`],
        [
          `warn: the configuration copy ${COPY} was not written: EEXIST: ${COPY}`,
        ],
      ],
    );
  });

  it('F-0602 AC-40 (c4505-copy-unremoved): a copy that can’t be removed is logged, and the run’s result stands', async () => {
    const world = copyWorld();
    world.unremovable = [COPY];
    const result = await withRunCopy(world.ports, '{}', () =>
      Promise.resolve('done'),
    );
    deepStrictEqual(
      [result, linesOf(world)],
      [
        'done',
        [
          `warn: the configuration copy ${COPY} was not removed: EBUSY: ${COPY}`,
        ],
      ],
    );
  });

  it('F-0602 AC-40 (c4505-copy-thrown): a failure that is not an Error is logged as its text', async () => {
    const world = copyWorld();
    world.ports.makeFolder = () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a port may reject with a value that is no Error
      Promise.reject('no space');
    await withRunCopy(world.ports, '{}', () => Promise.resolve());
    deepStrictEqual(linesOf(world), [
      `warn: the configuration copy ${COPY} was not written: no space`,
    ]);
  });

  it('#4637 (c4637-sweep-stale): a copy that last changed 25 hours ago is removed before the run', async () => {
    const world = copyWorld();
    const stale = `${FOLDER}/left-behind.json`;
    world.files[stale] = '{}';
    world.changed[stale] = CLOCK - 25 * HOUR;
    const seen: boolean[] = [];
    await withRunCopy(world.ports, '{}', () => {
      seen.push(stale in world.files);
      return Promise.resolve();
    });
    deepStrictEqual(seen, [false]);
  });

  it('#4637 (c4637-sweep-live): a copy that last changed 23 hours ago is kept', async () => {
    const world = copyWorld();
    const live = `${FOLDER}/live.json`;
    world.files[live] = '{}';
    world.changed[live] = CLOCK - 23 * HOUR;
    await withRunCopy(world.ports, '{}', () => Promise.resolve());
    deepStrictEqual(live in world.files, true);
  });

  it('#4637 (c4637-sweep-boundary): a copy that last changed exactly the stale time ago is kept', async () => {
    const world = copyWorld();
    const edge = `${FOLDER}/edge.json`;
    world.files[edge] = '{}';
    world.changed[edge] = CLOCK - STALE_COPY_MILLISECONDS;
    await withRunCopy(world.ports, '{}', () => Promise.resolve());
    deepStrictEqual(edge in world.files, true);
  });

  it('#4637 (c4637-sweep-other-files): a file that does not end in .json is kept however old', async () => {
    const world = copyWorld();
    const notes = `${FOLDER}/notes.txt`;
    world.files[notes] = 'mine';
    world.changed[notes] = CLOCK - 25 * HOUR;
    await withRunCopy(world.ports, '{}', () => Promise.resolve());
    deepStrictEqual(notes in world.files, true);
  });

  it('#4637 (c4637-sweep-listing-failed): a listing that fails is logged, and the run still runs with its copy', async () => {
    const world = copyWorld();
    world.listingFails = true;
    const given: Array<string | undefined> = [];
    await withRunCopy(world.ports, '{}', file => {
      given.push(file);
      return Promise.resolve();
    });
    deepStrictEqual(
      [given, linesOf(world)],
      [
        [COPY],
        [
          `warn: the configuration copies in ${FOLDER} were not swept: EACCES: ${FOLDER}`,
        ],
      ],
    );
  });

  it('#4637 (c4637-sweep-removal-failed): a removal that fails is logged, and the run still runs with its copy', async () => {
    const world = copyWorld();
    const stale = `${FOLDER}/stuck.json`;
    world.files[stale] = '{}';
    world.changed[stale] = CLOCK - 25 * HOUR;
    world.unremovable = [stale];
    const given: Array<string | undefined> = [];
    await withRunCopy(world.ports, '{}', file => {
      given.push(file);
      return Promise.resolve();
    });
    deepStrictEqual(
      [given, linesOf(world)],
      [
        [COPY],
        [
          `warn: the configuration copy ${stale} was not swept: EBUSY: ${stale}`,
        ],
      ],
    );
  });

  it('#4637 (c4637-sweep-time-failed): a time read that fails is logged, and the run still runs with its copy', async () => {
    const world = copyWorld();
    const unread = `${FOLDER}/unread.json`;
    world.files[unread] = '{}';
    world.ports.changedAt = () => Promise.reject(new Error('EIO'));
    const given: Array<string | undefined> = [];
    await withRunCopy(world.ports, '{}', file => {
      given.push(file);
      return Promise.resolve();
    });
    deepStrictEqual(
      [given, linesOf(world)],
      [[COPY], [`warn: the configuration copy ${unread} was not swept: EIO`]],
    );
  });
});
