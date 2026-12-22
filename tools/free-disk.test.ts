/**
 * @fileoverview free-disk: disk space on / for a part with a containers launch, made only when the part lacks it. Each row
 * runs the script itself with stand-ins for df, sudo and rm on a PATH of their own: df gives the free space a row sets,
 * then the space after a removal.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {describeHostScriptRuns} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  buildMachine,
  type Machine,
  removeMachine,
  runOnMachine,
  type ScriptRun,
} from './script-machine.ts';

/** The script the rows run. */
const SCRIPT = path.join(REPOSITORY_ROOT, 'tools', 'free-disk');

/** The free GiB the script holds a containers part needs, as it sets it. */
const NEEDED = Number(
  /^NEEDED_GIB=(\d+)$/mu.exec(readFileSync(SCRIPT, 'utf8'))?.[1],
);

/** The folders the script removes, in its order. */
const UNUSED =
  '/usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL';

/**
 * The stand-ins: df prints its header and $STAND_IN_FREE GiB on its first call, $STAND_IN_FREED on a later one; rm
 * writes its arguments to the call log.
 */
const STAND_INS: Readonly<Record<string, string>> = Object.fromEntries([
  [
    'df',
    [
      'echo "df $*" >>"$STAND_IN_CALLS"',
      'echo "Avail"',
      'if [ -e "$STAND_IN_CALLS.df" ]; then echo " ${STAND_IN_FREED}G"; else : >"$STAND_IN_CALLS.df"; echo " ${STAND_IN_FREE}G"; fi',
    ].join('\n'),
  ],
  ['sudo', 'exec "$@"'],
  ['rm', 'echo "rm $*" >>"$STAND_IN_CALLS"'],
]);

/** Runs the script with `parameters` on a machine whose / has `free` GiB free, and `freed` after a removal. */
function freeDiskRun(
  parameters: readonly string[],
  free: number,
  freed = free + 30,
): ScriptRun {
  const machine: Machine = buildMachine(
    'free-disk-',
    ['bash', 'tail', 'tr'],
    STAND_INS,
    {},
    '',
  );
  try {
    return runOnMachine(
      SCRIPT,
      machine,
      {
        STAND_IN_FREE: String(free),
        STAND_IN_FREED: String(freed),
      },
      parameters,
    );
  } finally {
    removeMachine(machine);
  }
}

/** What a run printed and did: its status, its lines (a removal's seconds as `<n>`) and the calls of the stand-ins. */
function outcomeOf(scriptRun: ScriptRun): {
  status: number | null;
  lines: string[];
  calls: string[];
} {
  return {
    status: scriptRun.status,
    lines: scriptRun.output
      .trim()
      .split('\n')
      .map(line => line.replace(/took \d+ s$/u, 'took <n> s')),
    calls: scriptRun.calls,
  };
}

describeHostScriptRuns('free-disk (#3880)', () => {
  it('a containers part with less free space than it needs removes the unused toolchains, and prints the space before and after', () => {
    deepStrictEqual(
      outcomeOf(freeDiskRun(['ssh,containers-a:one.test.ts'], NEEDED - 1, 61)),
      {
        status: 0,
        lines: [
          `free-disk: ${String(NEEDED - 1)} GiB free on /, less than the ${String(NEEDED)} GiB a containers part needs; removing ${UNUSED}`,
          'free-disk: 61 GiB free on / after the removal, which took <n> s',
        ],
        calls: [
          'df -BG --output=avail /',
          `rm -rf ${UNUSED}`,
          'df -BG --output=avail /',
        ],
      },
    );
  });

  it('a containers part with exactly the space it needs, or more, removes nothing', () => {
    deepStrictEqual(
      [NEEDED, NEEDED + 20].map(free =>
        outcomeOf(freeDiskRun(['@containers'], free)),
      ),
      [NEEDED, NEEDED + 20].map(free => ({
        status: 0,
        lines: [
          `free-disk: ${String(free)} GiB free on /, at least the ${String(NEEDED)} GiB a containers part needs, so nothing is removed`,
        ],
        calls: ['df -BG --output=avail /'],
      })),
    );
  });

  it('a part with no containers launch removes nothing, however little space it has', () => {
    deepStrictEqual(outcomeOf(freeDiskRun(['local,remote,ssh-newclient'], 2)), {
      status: 0,
      lines: [
        'free-disk: 2 GiB free on /; the part has no containers launch, so nothing is removed',
      ],
      calls: ['df -BG --output=avail /'],
    });
  });

  it('--left prints the free space the part left and removes nothing', () => {
    deepStrictEqual(outcomeOf(freeDiskRun(['--left'], 3)), {
      status: 0,
      lines: ['free-disk: the part left 3 GiB free on /'],
      calls: ['df -BG --output=avail /'],
    });
  });

  it('no launches, or more than one value, is a usage error that reads and removes nothing', () => {
    deepStrictEqual(
      [[], ['containers', 'ssh']].map(parameters =>
        outcomeOf(freeDiskRun(parameters, 3)),
      ),
      [0, 1].map(() => ({
        status: 2,
        lines: ['usage: tools/free-disk <launches> | --left'],
        calls: [],
      })),
    );
  });
});
