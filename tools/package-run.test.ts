import {deepStrictEqual, strictEqual} from 'node:assert';
import type {Stats} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {Writable} from 'node:stream';
import {FIXTURE} from './package-view.fixture.ts';
import {
  realPhases,
  runPackage,
  tablesPhase,
  type PackageOut,
  type PackagePhases,
} from './package-run.ts';
import {renderPackageRun} from './package-view.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** A Stats the fakes report: the rows read the size and nothing else. */
function statsOf(size: number): Stats {
  return {size} as unknown as Stats;
}

/** An output that records its writes, with the run's terminal flag, environment and arguments. */
function outOf(
  options: {
    isTerminal?: boolean;
    environment?: Record<string, string | undefined>;
    argv?: readonly string[];
  } = {},
): {output: PackageOut; writes: string[]} {
  const writes: string[] = [];
  const stream = new Writable({
    write(
      chunk: unknown,
      encoding: BufferEncoding,
      callback: () => void,
    ): void {
      writes.push(String(chunk));
      callback();
    },
  });
  const output: PackageOut = {
    stream,
    isTerminal: options.isTerminal ?? false,
    environment: options.environment ?? {},
    argv: options.argv ?? ['node', 'package-run.ts'],
  };
  return {output, writes};
}

/** The fake phases of the rows: the fixture's outcomes, their order, and the folders the package phase got. */
function fakePhases(
  options: {fail?: 'identifiers' | 'build' | 'package'; size?: number} = {},
): {
  phases: PackagePhases;
  order: string[];
  folders: string[][];
} {
  const order: string[] = [];
  const folders: string[][] = [];
  const size = options.size ?? 1024;
  const phases: PackagePhases = {
    identifiers: () => {
      order.push('identifiers');
      if (options.fail === 'identifiers') {
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve([...FIXTURE.identifiers]);
    },
    build: () => {
      order.push('build');
      if (options.fail === 'build') {
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve([...FIXTURE.build]);
    },
    package: (directory, argument) => {
      order.push('package');
      folders.push([...argument]);
      if (options.fail === 'package') {
        throw new Error('boom');
      }
      return FIXTURE.packages.map(item => item.line);
    },
    stat: () => statsOf(size),
  };
  return {phases, order, folders};
}

/** The summary lines of a render with their measured timings removed. */
function withoutTiming(text: string): string {
  return text
    .split('\n')
    .map(line => {
      if (line.includes('minted') || line.includes('forged')) {
        return line.replace(/\s+\S+$/, '');
      }
      if (line.includes('ready for liftoff')) {
        return line.replace(/ \u00B7 {2}\S+ total/, ' \u00B7  total');
      }
      return line;
    })
    .join('\n');
}

/** The run the fake phases of a size produce: the fixture's outcomes, the size on every package, each phase taking `phaseMilliseconds`. */
function runOf(size: number, phaseMilliseconds = 1) {
  return {
    identifiers: [...FIXTURE.identifiers],
    build: [...FIXTURE.build],
    packages: FIXTURE.packages.map(item => ({
      line: item.line,
      bytes: size,
    })),
    milliseconds: {
      identifiers: phaseMilliseconds,
      build: phaseMilliseconds,
      package: phaseMilliseconds,
    },
  };
}

/** The writes of a terminal run of the fake phases, whose clock moves `phaseMilliseconds` over each phase. */
async function styledRunOf(
  phaseMilliseconds: number,
  environment: Record<string, string> = {},
): Promise<string[]> {
  const {phases} = fakePhases({size: 4096});
  const {output, writes} = outOf({isTerminal: true, environment});
  const clock = performance.now.bind(performance);
  let now = 0;
  performance.now = () => {
    const reading = now;
    now += phaseMilliseconds;
    return reading;
  };
  try {
    await runPackage('/root', phases, output);
  } finally {
    performance.now = clock;
  }
  return writes;
}

/** `text` without its ANSI SGR codes. */
function withoutCodes(text: string): string {
  // eslint-disable-next-line no-control-regex -- the escape is U+001B, the SGR introducer
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

/** The stderr a run writes and its exit code, the real ones restored when it ends. */
async function capture(
  work: () => Promise<void>,
): Promise<{errors: string[]; exitCode: string | number | null | undefined}> {
  const previous = process.stderr.write.bind(process.stderr);
  const savedExit = process.exitCode;
  const errors: string[] = [];
  process.stderr.write = (chunk: unknown) => {
    errors.push(String(chunk));
    return true;
  };
  try {
    await work();
  } finally {
    process.stderr.write = previous;
  }
  const exitCode = process.exitCode;
  process.exitCode = savedExit;
  return {errors, exitCode};
}

describe('the phases of a run (tooling-46 §3)', () => {
  it('tooling-46 §3: they run in order, identifiers then build then package, and the package phase gets no folders', async () => {
    const {phases, order, folders} = fakePhases();
    const {output} = outOf();
    await runPackage('/root', phases, output);
    deepStrictEqual(
      {order, folders: folders.flat()},
      {
        order: ['identifiers', 'build', 'package'],
        folders: [],
      },
    );
  });

  it('tooling-46 §3: the arguments after the script name, without the flags, are the package folders', async () => {
    const {phases, folders} = fakePhases();
    const {output} = outOf({
      isTerminal: true,
      argv: [
        'node',
        'package-run.ts',
        'remote-explorer',
        '--plain',
        'remote-ssh',
      ],
    });
    await runPackage('/root', phases, output);
    deepStrictEqual(folders, [['remote-explorer', 'remote-ssh']]);
  });
});

describe('the plain lines of a run (tooling-46 §1)', () => {
  it('tooling-46 §1: every line is the phase name and the outcome, in order, and nothing else', async () => {
    const {phases} = fakePhases();
    const {output, writes} = outOf();
    await runPackage('/root', phases, output);
    strictEqual(
      writes.join(''),
      [
        ...FIXTURE.identifiers.map(line => `identifiers: ${line}\n`),
        ...FIXTURE.build.map(line => `build: ${line}\n`),
        ...FIXTURE.packages.map(item => `package: ${item.line}\n`),
      ].join(''),
    );
  });

  it('tooling-46 §3: --plain keeps them on a terminal', async () => {
    const {phases} = fakePhases();
    const {output, writes} = outOf({
      isTerminal: true,
      argv: ['node', 'package-run.ts', '--plain'],
    });
    await runPackage('/root', phases, output);
    deepStrictEqual(
      [writes[0], writes.at(-1)],
      [
        'identifiers: remote-containers: src/identifiers.generated.ts\n',
        'package: remote-ssh-edit: dist/remote-ssh-edit-0.1.0.vsix\n',
      ],
    );
  });
});

describe('the styled modes of a run (tooling-46 §3)', () => {
  it('tooling-46 §3: styled-mono writes once, the render of the run with the fake sizes and non-negative timings', async () => {
    const writes = await styledRunOf(5, {NO_COLOR: '1'});
    const written = writes[0] ?? '';
    const expected = renderPackageRun(runOf(4096, 5), 'styled-mono');
    const timed = written
      .split('\n')
      .filter(line => line.includes('minted') || line.includes('forged'))
      .map(line => /(\d+(?:\.\d+)?)(ms|s)$/.exec(line)?.[1]);
    deepStrictEqual(
      [
        writes.length,
        withoutTiming(written),
        timed.every(part => part !== undefined && Number(part) >= 0),
        written.includes('4 KB'),
      ],
      [1, withoutTiming(expected), true, true],
    );
  });

  it('the styled mode is the same layout with its codes', async () => {
    const writes = await styledRunOf(5);
    const written = writes[0] ?? '';
    deepStrictEqual(
      [
        writes.length,
        withoutTiming(withoutCodes(written)),
        written.includes('\x1b[1;35m'),
        written.includes('\x1b[32m'),
        written.includes('\x1b[31m'),
      ],
      [
        1,
        withoutTiming(renderPackageRun(runOf(4096, 5), 'styled-mono')),
        true,
        true,
        false,
      ],
    );
  });

  it('the styled banner is the render of the run whatever its elapsed time, whether the total is 999ms or 1.0s long', async () => {
    const compared = [];
    for (const phaseMilliseconds of [333, 334]) {
      const stripped = withoutCodes(
        (await styledRunOf(phaseMilliseconds))[0] ?? '',
      );
      compared.push([
        withoutTiming(stripped),
        / (\S+) total/.exec(stripped)?.[1],
      ]);
    }
    deepStrictEqual(compared, [
      [
        withoutTiming(renderPackageRun(runOf(4096, 333), 'styled-mono')),
        '999ms',
      ],
      [
        withoutTiming(renderPackageRun(runOf(4096, 334), 'styled-mono')),
        '1.0s',
      ],
    ]);
  });
});

describe('an error in a phase (tooling-46 §3)', () => {
  it('tooling-46 §3: a failing build in plain shows the finished lines, stderr the error, no package phase, exit code 1', async () => {
    const {phases, order} = fakePhases({fail: 'build'});
    const {output, writes} = outOf();
    const {errors, exitCode} = await capture(async () => {
      await runPackage('/root', phases, output);
    });
    deepStrictEqual(
      {
        lines: writes.join(''),
        errors,
        order,
        exitCode,
      },
      {
        lines: FIXTURE.identifiers
          .map(line => `identifiers: ${line}\n`)
          .join(''),
        errors: ['build: boom\n'],
        order: ['identifiers', 'build'],
        exitCode: 1,
      },
    );
  });

  it('a failing identifiers phase in plain names the phase and runs no later phase', async () => {
    const {phases, order} = fakePhases({fail: 'identifiers'});
    const {output, writes} = outOf();
    const {errors, exitCode} = await capture(async () => {
      await runPackage('/root', phases, output);
    });
    deepStrictEqual(
      {writes, errors, order, exitCode},
      {
        writes: [],
        errors: ['identifiers: boom\n'],
        order: ['identifiers'],
        exitCode: 1,
      },
    );
  });

  it('a failing package phase in plain names the phase, and ran all three', async () => {
    const {phases, order} = fakePhases({fail: 'package'});
    const {output, writes} = outOf();
    const {errors, exitCode} = await capture(async () => {
      await runPackage('/root', phases, output);
    });
    deepStrictEqual(
      {writes: writes.join(''), errors, order, exitCode},
      {
        writes: [
          ...FIXTURE.identifiers.map(line => `identifiers: ${line}\n`),
          ...FIXTURE.build.map(line => `build: ${line}\n`),
        ].join(''),
        errors: ['package: boom\n'],
        order: ['identifiers', 'build', 'package'],
        exitCode: 1,
      },
    );
  });

  it('tooling-46 §3: a failing build in styled-mono shows the finished phases, then the error line', async () => {
    const {phases} = fakePhases({fail: 'build'});
    const {output, writes} = outOf({
      isTerminal: true,
      environment: {NO_COLOR: '1'},
    });
    const {exitCode} = await capture(async () => {
      await runPackage('/root', phases, output);
    });
    const mono = writes[0] ?? '';
    deepStrictEqual(
      {
        writes: writes.length,
        names: ['remote-containers', 'remote-explorer', 'remote-ssh-edit'].map(
          name => mono.includes(name),
        ),
        buildHeader: mono.includes('BUILD'),
        error: writes[1] ?? '',
        exitCode,
      },
      {
        writes: 2,
        names: [true, true, true],
        buildHeader: false,
        error: '  \u2716 build: boom\n',
        exitCode: 1,
      },
    );
  });

  it('a failing build in styled shows the error line in red', async () => {
    const {phases} = fakePhases({fail: 'build'});
    const {output, writes} = outOf({isTerminal: true});
    const {exitCode} = await capture(async () => {
      await runPackage('/root', phases, output);
    });
    deepStrictEqual(
      {writes: writes.length, error: writes[1] ?? '', exitCode},
      {
        writes: 2,
        error: '\x1b[31m  \u2716 build: boom\x1b[0m\n',
        exitCode: 1,
      },
    );
  });
});

describe('the identifiers phase (tooling-41)', () => {
  it('tooling-41: it writes the identifier tables, then the locale tables, and gives the identifier outcomes', async () => {
    const calls: string[] = [];
    const outcomes = await tablesPhase(
      root => {
        calls.push(`identifiers ${root}`);
        return Promise.resolve(['remote-ssh: table']);
      },
      root => {
        calls.push(`locales ${root}`);
      },
    )('/repo');
    deepStrictEqual(
      {calls, outcomes},
      {
        calls: ['identifiers /repo', 'locales /repo'],
        outcomes: ['remote-ssh: table'],
      },
    );
  });
});

describe('the package phase of the real run (#3397)', () => {
  it('names the release reference of the run in the README base URLs, which `pnpm package` takes, and HEAD when the run names none', () => {
    const workspace = new TemporaryWorkspace('package-phase');
    try {
      workspace.writeManifest('remote-a', {
        version: '1.2.3',
        main: './dist/extension.js',
        publisher: 'remote-oss',
        name: 'remote-ssh',
        license: 'MIT',
        engines: {vscode: '^1.125.0'},
        repository: {
          type: 'git',
          url: 'https://github.com/remote-oss/remote.git',
          directory: 'packages/remote-a',
        },
      });
      workspace.write('packages/remote-a/dist/extension.js', '');
      function bases(
        environment: Record<string, string | undefined>,
      ): string[] {
        const calls: string[][] = [];
        realPhases(environment, vsceArguments => {
          calls.push(vsceArguments);
          return vsceArguments[0] === 'ls'
            ? 'package.json\nLICENSE\ndist/extension.js\n'
            : '';
        }).package(workspace.root, []);
        return (
          calls
            .find(each => each[0] === 'package')
            ?.filter(each => each.startsWith('https://')) ?? []
        );
      }
      deepStrictEqual(
        [bases({REMOTE_OSS_RELEASE_REF: 'remote-ssh-v0.1.0'}), bases({})],
        [
          [
            'https://github.com/remote-oss/remote/blob/remote-ssh-v0.1.0/packages/remote-a',
            'https://github.com/remote-oss/remote/raw/remote-ssh-v0.1.0/packages/remote-a',
          ],
          [
            'https://github.com/remote-oss/remote/blob/HEAD/packages/remote-a',
            'https://github.com/remote-oss/remote/raw/HEAD/packages/remote-a',
          ],
        ],
      );
    } finally {
      workspace.remove();
    }
  });
});
