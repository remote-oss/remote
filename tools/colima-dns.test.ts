/**
 * @fileoverview The resolvers the hosted macOS job starts colima's VM with (#5162), and platform.yml's step that fails
 * when the VM still can't resolve the registry, run as the workflow runs it, in bash -e, over a stand-in for colima.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {stepScript, workflowText} from './workflow-steps.ts';

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** The check's step name in platform.yml. */
const CHECK_STEP = 'The colima VM resolves the registry';

/** The public resolvers the hosted job's start gives the VM, in order. */
const RESOLVERS = ['1.1.1.1', '8.8.8.8'];

/**
 * What the colima stand-in holds: the VM's dnsmasq upstreams (none: no dnsmasq file), whether the VM has getent, and
 * the exit code of getent's lookup.
 */
interface FakeMachine {
  upstreams: string[];
  hasGetent: boolean;
  lookupCode: number;
}

/** How the step ended, the lines it printed, and the colima calls it made, in order. */
interface CheckEnd {
  status: number | null;
  lines: string[];
  calls: string[];
}

/**
 * A stand-in for colima: `ssh -- grep` prints the dnsmasq upstreams, or fails as grep does on a missing file;
 * `command -v getent` prints its path, or fails when the VM has none; and `timeout 30 getent hosts` prints the address,
 * fails with the code it is given, or fails as `timeout` does on a missing program (127).
 */
const COLIMA_STAND_IN = [
  'colima() {',
  '  printf \'%s\\n\' "$*" >>"$PROBE_CALLS"',
  '  case "$*" in',
  '    "ssh -- grep ^server= /etc/dnsmasq.d/01-colima.conf")',
  '      [ -n "$PROBE_UPSTREAMS" ] || { echo "grep: no such file" >&2; return 2; }',
  "      printf 'server=%s\\n' ${PROBE_UPSTREAMS//,/ } ;;",
  '    "ssh -- sh -c command -v getent")',
  '      [ "$PROBE_GETENT" = yes ] && echo /usr/bin/getent ;;',
  '    "ssh -- timeout 30 getent hosts registry-1.docker.io")',
  '      [ "$PROBE_GETENT" = yes ] || { echo "timeout: failed to run command getent" >&2; return 127; }',
  '      [ "$PROBE_LOOKUP" != 0 ] || echo "203.0.113.7     registry-1.docker.io"',
  '      return "$PROBE_LOOKUP" ;;',
  '    *) return 127 ;;',
  '  esac',
  '}',
].join('\n');

/** The --dns resolvers of the `colima start` line in `script`, in order. */
function startResolvers(script: string): string[] {
  const startLine =
    script.split('\n').find(line => line.includes('colima start ')) ?? '';
  return [...startLine.matchAll(/--dns (\S+)/gu)].map(match => match[1] ?? '');
}

/** Runs the check step in bash -e over the colima stand-in holding `machine`. */
function runCheck(machine: FakeMachine): CheckEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'colima-dns-'));
  const callsFile = path.join(folder, 'calls.txt');
  try {
    const ended = spawnSync(
      'bash',
      [
        '-e',
        '-c',
        `${COLIMA_STAND_IN}\n${stepScript(PLATFORM_WORKFLOW, CHECK_STEP)}`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROBE_UPSTREAMS: machine.upstreams.join(','),
          PROBE_GETENT: machine.hasGetent ? 'yes' : 'no',
          PROBE_LOOKUP: String(machine.lookupCode),
          PROBE_CALLS: callsFile,
        },
      },
    );
    return {
      status: ended.status,
      lines: ended.stdout.split('\n').filter(line => line !== ''),
      calls: existsSync(callsFile)
        ? readFileSync(callsFile, 'utf8')
            .split('\n')
            .filter(line => line !== '')
        : [],
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The three calls the check makes, in order. */
const CHECK_CALLS = [
  'ssh -- grep ^server= /etc/dnsmasq.d/01-colima.conf',
  'ssh -- sh -c command -v getent',
  'ssh -- timeout 30 getent hosts registry-1.docker.io',
];

/** What the stand-in prints for getent's path and for its lookup of the registry. */
const RESOLVED = ['/usr/bin/getent', '203.0.113.7     registry-1.docker.io'];

/** The lines a VM with both upstreams prints before its tool check. */
const UPSTREAM_LINES = ['server=1.1.1.1', 'server=8.8.8.8'];

describe("colima's resolvers on macOS (#5162)", function () {
  this.timeout(30_000);

  it("the hosted job's colima start gives the VM the two public resolvers", () => {
    deepStrictEqual(
      startResolvers(
        stepScript(PLATFORM_WORKFLOW, 'Docker for linux/x86_64 through colima'),
      ),
      RESOLVERS,
    );
  });

  it('a VM that resolves the registry passes the check, after its upstreams and getent are shown', () => {
    deepStrictEqual(
      runCheck({upstreams: RESOLVERS, hasGetent: true, lookupCode: 0}),
      {status: 0, lines: [...UPSTREAM_LINES, ...RESOLVED], calls: CHECK_CALLS},
    );
  });

  it("a VM image without colima's dnsmasq file shows no upstreams, and the lookup still decides", () => {
    deepStrictEqual(runCheck({upstreams: [], hasGetent: true, lookupCode: 0}), {
      status: 0,
      lines: RESOLVED,
      calls: CHECK_CALLS,
    });
  });

  it("a VM whose lookup fails fails the check with the resolver's error, not the rows' timeouts", () => {
    deepStrictEqual(
      runCheck({upstreams: RESOLVERS, hasGetent: true, lookupCode: 2}),
      {
        status: 1,
        lines: [
          ...UPSTREAM_LINES,
          '/usr/bin/getent',
          "::error::colima's VM can't resolve registry-1.docker.io within 30 s, so every pull and build would time out (#5162)",
        ],
        calls: CHECK_CALLS,
      },
    );
  });

  it('run 48406117864: a VM without the lookup tool fails the check as that, before any lookup, never as a broken resolver', () => {
    deepStrictEqual(
      runCheck({upstreams: RESOLVERS, hasGetent: false, lookupCode: 0}),
      {
        status: 1,
        lines: [
          ...UPSTREAM_LINES,
          "::error::colima's VM has no getent, so this step can't check its resolver (#5162)",
        ],
        calls: CHECK_CALLS.slice(0, 2),
      },
    );
  });
});
