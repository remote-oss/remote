import {deepStrictEqual, throws} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  descendantRootOf,
  processStatOf,
  psTableOf,
  processTreeOf,
  refusedTargets,
  treeOf,
  type ProcessStat,
} from './process-tree.ts';

/** One line of a `stat` file, with its fields in place. */
function statLine(
  processId: number,
  command: string,
  parent: number,
  group: number,
): string {
  return `${String(processId)} (${command}) S ${String(parent)} ${String(group)} 0 -1 4194304 0`;
}

describe('the process tree read from stat lines', () => {
  /** The run's tree: the machine's root, the run's process, the editor and the editor's window. */
  function standardEntries(): ReadonlyArray<readonly [string, string]> {
    return [
      ['1', statLine(1, 'init', 0, 1)],
      ['100', statLine(100, 'node', 1, 100)],
      ['200', statLine(200, 'code', 100, 200)],
      ['300', statLine(300, 'code renderer', 200, 200)],
      ['400', statLine(400, 'ext host', 300, 300)],
    ];
  }

  /** Writes `entries` to the fixture folder as its stat files. */
  function writeEntries(
    entries: ReadonlyArray<readonly [string, string]>,
  ): void {
    for (const entry of entries) {
      writeFileSync(path.join(folder, entry[0]), entry[1]);
    }
  }

  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'process-tree-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('reads the parent and group fields after the command name, which may hold spaces and parentheses', () => {
    deepStrictEqual(
      {
        plain: processStatOf(400, statLine(400, 'ext host', 300, 200)),
        parenthesised: processStatOf(400, statLine(400, 'a (b) c', 300, 200)),
      },
      {
        plain: {processId: 400, parent: 300, group: 200},
        parenthesised: {processId: 400, parent: 300, group: 200},
      },
    );
  });

  it('reads the processes of a folder of stat files named by their process id', () => {
    writeFileSync(path.join(folder, '100'), statLine(100, 'node', 1, 100));
    writeFileSync(path.join(folder, '200'), statLine(200, 'code', 100, 200));
    writeFileSync(path.join(folder, 'notapid'), '');
    const tree = processTreeOf(folder);
    deepStrictEqual(
      {
        size: tree.size,
        hundred: tree.get(100),
        twoHundred: tree.get(200),
        notAPid: tree.get(99),
      },
      {
        size: 2,
        hundred: {processId: 100, parent: 1, group: 100},
        twoHundred: {processId: 200, parent: 100, group: 200},
        notAPid: undefined,
      },
    );
  });

  it('reads a process from a directory that holds its stat file, as /proc lays it out', () => {
    mkdirSync(path.join(folder, '200'));
    writeFileSync(
      path.join(folder, '200', 'stat'),
      statLine(200, 'code', 100, 200),
    );
    deepStrictEqual(processTreeOf(folder).get(200), {
      processId: 200,
      parent: 100,
      group: 200,
    });
  });

  it('leaves out a process whose file vanished between the listing and the read', () => {
    writeFileSync(path.join(folder, '100'), statLine(100, 'node', 1, 100));
    writeFileSync(path.join(folder, '200'), statLine(200, 'code', 100, 200));
    rmSync(path.join(folder, '200'));
    mkdirSync(path.join(folder, '300'));
    deepStrictEqual([...processTreeOf(folder).keys()], [100]);
  });

  it('stops the parent walk at the process the root started', () => {
    writeEntries(standardEntries());
    const tree = processTreeOf(folder);
    deepStrictEqual(
      [descendantRootOf(tree, 400, 100), descendantRootOf(tree, 200, 100)],
      [200, 200],
    );
  });

  it('fails when the start is not in the tree', () => {
    throws(() => descendantRootOf(processTreeOf(folder), 999, 100), {
      message: 'the process 999 is not in the tree',
    });
  });

  it('fails when an ancestor is not in the tree', () => {
    writeFileSync(path.join(folder, '200'), statLine(200, 'code', 100, 200));
    writeFileSync(path.join(folder, '500'), statLine(500, 'other', 1, 500));
    throws(() => descendantRootOf(processTreeOf(folder), 200, 500), {
      message: 'the process 200 is not in the tree',
    });
  });

  it("fails when the chain reaches the machine's root process instead of the root", () => {
    writeFileSync(path.join(folder, '100'), statLine(100, 'node', 0, 100));
    writeFileSync(path.join(folder, '200'), statLine(200, 'code', 100, 200));
    writeFileSync(path.join(folder, '500'), statLine(500, 'other', 1, 500));
    throws(() => descendantRootOf(processTreeOf(folder), 200, 500), {
      message: 'the process 200 never comes under 500',
    });
  });

  it('collects the whole tree of a root, including the root, in id order', () => {
    writeEntries([
      ...standardEntries(),
      ['500', statLine(500, 'unrelated', 1, 500)],
    ]);
    const tree = processTreeOf(folder);
    deepStrictEqual(
      {
        twoHundred: treeOf(tree, 200),
        threeHundred: treeOf(tree, 300),
        fiveHundred: treeOf(tree, 500),
      },
      {
        twoHundred: [200, 300, 400],
        threeHundred: [300, 400],
        fiveHundred: [500],
      },
    );
  });
});

describe('a parent cycle in a table of Windows processes (#3561)', () => {
  it('#3561: the walk to the root of a process that is in a parent cycle fails and ends', () => {
    const cycle = new Map<number, ProcessStat>([
      [1, {processId: 1, parent: 2, group: 0}],
      [2, {processId: 2, parent: 1, group: 0}],
    ]);
    throws(
      () => descendantRootOf(cycle, 1, 99),
      /the process 1 never comes under 99/,
    );
  });

  it('#3561: the ancestors of the harness in a parent cycle are each listed once, and the walk ends', () => {
    const cycle = new Map<number, ProcessStat>([
      [100, {processId: 100, parent: 200, group: 0}],
      [200, {processId: 200, parent: 300, group: 0}],
      [300, {processId: 300, parent: 200, group: 0}],
    ]);
    deepStrictEqual(
      refusedTargets(
        cycle,
        {processId: 100, group: 0},
        {kind: 'processes', processIds: [300, 400]},
      ),
      ['the process 300 is the harness itself or one of its ancestors'],
    );
  });
});

describe('the victims a kill must refuse (tooling-67)', () => {
  /** One entry of a tree, by its id, parent and group. */
  function entry(
    processId: number,
    parent: number,
    group: number,
  ): ProcessStat {
    return {processId, parent, group};
  }

  const harnessSelf = {processId: 100, group: 100};

  /** The harness and its two ancestors: the machine's root, the harness's parent, the harness. */
  const ANCESTRY = new Map<number, ProcessStat>([
    [1, entry(1, 0, 1)],
    [10, entry(10, 1, 10)],
    [100, entry(100, 10, 100)],
  ]);

  it("tooling-67: a group equal to the harness's own is refused, and a different group is safe", () => {
    const tree = new Map<number, ProcessStat>([[100, entry(100, 1, 100)]]);
    deepStrictEqual(
      [
        refusedTargets(tree, harnessSelf, {kind: 'group', group: 100}),
        refusedTargets(tree, harnessSelf, {kind: 'group', group: 200}),
      ],
      [["the process group 100 is the harness's own"], []],
    );
  });

  it("tooling-67: a process list that holds the harness's pid, its parent and its grandparent is refused, each named", () => {
    deepStrictEqual(
      refusedTargets(ANCESTRY, harnessSelf, {
        kind: 'processes',
        processIds: [100, 10, 1, 200],
      }),
      [
        'the process 100 is the harness itself or one of its ancestors',
        'the process 10 is the harness itself or one of its ancestors',
        'the process 1 is the harness itself or one of its ancestors',
      ],
    );
  });

  it("tooling-67: a list with only the window's own tree is safe", () => {
    const windowTree = new Map<number, ProcessStat>([
      ...ANCESTRY,
      [300, entry(300, 100, 300)],
      [400, entry(400, 300, 300)],
    ]);
    deepStrictEqual(
      refusedTargets(windowTree, harnessSelf, {
        kind: 'processes',
        processIds: [300, 400],
      }),
      [],
    );
  });

  it('tooling-67: an empty list is safe', () => {
    const tree = new Map<number, ProcessStat>([
      [1, entry(1, 0, 1)],
      [100, entry(100, 1, 100)],
    ]);
    deepStrictEqual(
      refusedTargets(tree, harnessSelf, {kind: 'processes', processIds: []}),
      [],
    );
  });

  it('tooling-67: a harness not in the tree refuses its own pid alone', () => {
    const tree = new Map<number, ProcessStat>([[200, entry(200, 1, 200)]]);
    deepStrictEqual(
      refusedTargets(tree, harnessSelf, {
        kind: 'processes',
        processIds: [100, 200],
      }),
      ['the process 100 is the harness itself or one of its ancestors'],
    );
  });

  it('tooling-67: a harness whose parent field is zero refuses its own pid alone', () => {
    const tree = new Map<number, ProcessStat>([
      [100, entry(100, 0, 100)],
      [200, entry(200, 100, 200)],
    ]);
    deepStrictEqual(
      refusedTargets(tree, harnessSelf, {
        kind: 'processes',
        processIds: [100, 200],
      }),
      ['the process 100 is the harness itself or one of its ancestors'],
    );
  });

  it('tooling-67: an ancestor missing from the tree ends the walk, and what was reached is still refused', () => {
    const tree = new Map<number, ProcessStat>([
      [100, entry(100, 10, 100)],
      [200, entry(200, 1, 200)],
    ]);
    deepStrictEqual(
      refusedTargets(tree, harnessSelf, {
        kind: 'processes',
        processIds: [100, 10, 200],
      }),
      [
        'the process 100 is the harness itself or one of its ancestors',
        'the process 10 is the harness itself or one of its ancestors',
      ],
    );
  });
});

describe('the process table listed by ps', () => {
  it('reads the id, the parent and the group of every line, in the spaces ps leaves between the columns', () => {
    const table = psTableOf(
      [
        '    1     1     1',
        '  100     1   100',
        '  200   100   200',
        '  300   200   200',
      ].join('\n'),
    );
    deepStrictEqual(
      [...table.values()].map(stat => [
        stat.processId,
        stat.parent,
        stat.group,
      ]),
      [
        [1, 1, 1],
        [100, 1, 100],
        [200, 100, 200],
        [300, 200, 200],
      ],
    );
  });

  it('leaves out a line that is not exactly three whole numbers', () => {
    const table = psTableOf(
      [
        '  100     1   100',
        '',
        '  200  not-a-number   200',
        '  300   200',
        '  400 0.5     400',
        '  500   100   500   7',
        '  600   100   not-a-number',
      ].join('\n'),
    );
    deepStrictEqual([...table.keys()], [100]);
  });

  it('leaves out a pid that is not a positive whole number', () => {
    const table = psTableOf(
      ['     0     0     0', '   -5     1     5', '  1.5     1     1'].join(
        '\n',
      ),
    );
    deepStrictEqual([...table.keys()], []);
  });

  it('holds nothing for an empty listing', () => {
    deepStrictEqual([...psTableOf('').keys()], []);
  });
});
