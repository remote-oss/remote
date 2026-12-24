import {deepStrictEqual} from 'node:assert';
import {
  type ProcessEntry,
  type ProcessPort,
  recordedProcessesOf,
  windowsProcessPort,
} from '../../src/surfaces/process-tree.ts';

/** A process entry, created at `created`. */
function entry(
  processId: number,
  parentId: number,
  created = 'c1',
): ProcessEntry {
  return {processId, parentId, created};
}

/** A port over a list that a row changes between its calls, which records the processes it ended. */
interface FakePort {
  entries: readonly ProcessEntry[];
  ended: number[];
  listings: number;
  failure: unknown;
  port: ProcessPort;
}

/** A port over `initial`. */
function portOf(initial: readonly ProcessEntry[]): FakePort {
  const made: FakePort = {
    entries: initial,
    ended: [],
    listings: 0,
    failure: undefined,
    port: {
      list: () => {
        made.listings++;
        return made.failure === undefined
          ? Promise.resolve(made.entries)
          : // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a port that rejects with a text, on purpose
            Promise.reject(made.failure);
      },
      end: (processId: number) => {
        made.ended.push(processId);
      },
    },
  };
  return made;
}

/** A port over `initial` and the processes recorded under the terminal's own, 100, after the read has run. */
async function recordedOver(initial: readonly ProcessEntry[]) {
  const made = portOf(initial);
  const recorded = recordedProcessesOf(made.port);
  recorded.record(Promise.resolve(100));
  await new Promise(resolve => setImmediate(resolve));
  return {made, recorded};
}

describe('the processes under a Windows login terminal (card #5919)', () => {
  it('F-2310 AC-10: the processes under the terminal’s own, at any depth, are ended, and the root and the others are not', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100),
      entry(102, 101),
      entry(200, 1),
      entry(201, 200),
    ]);
    deepStrictEqual(
      [await recorded.endAll(), made.ended],
      [undefined, [101, 102]],
    );
  });

  it('F-2310 AC-10: the records of several questions are merged, and a process that is gone is not ended', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100),
    ]);
    made.entries = [entry(100, 1), entry(101, 100), entry(102, 100)];
    recorded.record(Promise.resolve(100));
    await recorded.endAll();
    made.entries = [entry(100, 1), entry(102, 100)];
    made.ended.length = 0;
    await recorded.endAll();
    deepStrictEqual(made.ended, [102]);
  });

  it('F-2310 AC-10: a process id that another process reused, with a creation time of its own, is not ended', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100, 'first'),
      entry(102, 100),
    ]);
    made.entries = [entry(100, 1), entry(101, 1, 'reused'), entry(102, 100)];
    await recorded.endAll();
    deepStrictEqual(made.ended, [102]);
  });

  it('F-2310 AC-10: with no port, as off Windows, nothing is read and nothing is ended', async () => {
    const recorded = recordedProcessesOf(undefined);
    recorded.record(Promise.resolve(100));
    deepStrictEqual(await recorded.endAll(), undefined);
  });

  it('F-2310 AC-10: with nothing kept, endAll reads nothing more: no question, or a terminal with no process of its own', async () => {
    const asked = portOf([entry(100, 1), entry(101, 100)]);
    const none = recordedProcessesOf(asked.port);
    const unasked = await none.endAll();
    const silent = portOf([entry(100, 1), entry(101, 100)]);
    const recorded = recordedProcessesOf(silent.port);
    recorded.record(Promise.resolve(undefined));
    deepStrictEqual(
      [
        unasked,
        asked.listings,
        await recorded.endAll(),
        silent.ended,
        silent.listings,
      ],
      [undefined, 0, undefined, [], 0],
    );
  });

  it('F-2310 AC-10: a read that fails is one failure, and what was kept is still ended', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100),
    ]);
    made.failure = new Error('the listing failed');
    recorded.record(Promise.resolve(100));
    await new Promise(resolve => setImmediate(resolve));
    made.failure = undefined;
    deepStrictEqual(
      [await recorded.endAll(), made.ended],
      ['the listing failed', [101]],
    );
  });

  it('F-2310 AC-10: an end that throws for one process, which exited since the listing, still ends the others and is the failure', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100),
      entry(102, 100),
    ]);
    made.port.end = (processId: number) => {
      if (processId === 101) {
        throw new Error('no such process');
      }
      made.ended.push(processId);
    };
    deepStrictEqual(
      [await recorded.endAll(), made.ended],
      ['no such process', [102]],
    );
  });

  it('F-2310 AC-10: a listing that fails at the end is the failure, with nothing ended, whether it threw an error or not', async () => {
    const {made, recorded} = await recordedOver([
      entry(100, 1),
      entry(101, 100),
    ]);
    made.failure = 'no listing';
    deepStrictEqual([await recorded.endAll(), made.ended], ['no listing', []]);
  });

  it('F-2310 AC-10: the Windows port lists the processes PowerShell gives, as an array or as one object, and ends by the function it is given', async () => {
    const calls: Array<[string, readonly string[]]> = [];
    const ended: number[] = [];
    let output = '';
    const port = windowsProcessPort(
      (program, parameters) => {
        calls.push([program, parameters]);
        return Promise.resolve(output);
      },
      processId => {
        ended.push(processId);
      },
    );
    output =
      '[{"ProcessId":4,"ParentProcessId":0,"Created":"a"},{"ProcessId":8,"ParentProcessId":4,"Created":"b"}]';
    const several = await port.list();
    output = '{"ProcessId":5,"ParentProcessId":1,"Created":"c"}';
    const single = await port.list();
    port.end(8);
    deepStrictEqual(
      [several, single, ended, calls[0]?.[0], calls[0]?.[1].slice(0, 2)],
      [
        [entry(4, 0, 'a'), entry(8, 4, 'b')],
        [entry(5, 1, 'c')],
        [8],
        'powershell.exe',
        ['-NoProfile', '-NonInteractive'],
      ],
    );
  });
});
