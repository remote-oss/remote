import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {type RunCopyPorts, withRunCopy} from '../../src/attach/run-copy.ts';

const FOLDER = '/storage/attach-runs';
const COPY = path.join(FOLDER, 'copy-1.json');

/** The file system a copy sees: what it holds, what was done to it, and the failures it is set to give. */
interface CopyWorld {
  files: Record<string, string>;
  steps: string[];
  removeFails: boolean;
  sink: MemorySink;
  ports: RunCopyPorts;
}

function copyWorld(): CopyWorld {
  const sink = new MemorySink();
  const world: CopyWorld = {
    files: {},
    steps: [],
    removeFails: false,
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
        if (world.removeFails) {
          return Promise.reject(new Error(`EBUSY: ${file}`));
        }
        world.steps.push(`remove ${file}`);
        world.files = Object.fromEntries(
          Object.entries(world.files).filter(([name]) => name !== file),
        );
        return Promise.resolve();
      },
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
    world.removeFails = true;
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
});
