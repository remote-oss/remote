/**
 * @fileoverview The resolvers colima's VM is started with on macOS (#5162), on the hosted job's start and on
 * tools/remote-target/macos.sh's, and platform.yml's step that fails when the VM still can't resolve the registry, run
 * as the workflow runs it, in bash -e, over a stand-in for colima.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {REPOSITORY_ROOT} from './repository.ts';
import {stepScript, workflowText} from './workflow-steps.ts';

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** The check's step name in platform.yml. */
const CHECK_STEP = 'The colima VM resolves the registry';

/** The public resolvers both starts give the VM, in order. */
const RESOLVERS = ['1.1.1.1', '8.8.8.8'];

/** What the colima stand-in holds: the VM's dnsmasq upstreams (none: no dnsmasq file), and the lookup's exit code. */
interface FakeMachine {
  upstreams: string[];
  lookupCode: number;
}

/** How the step ended, the lines it printed, and the colima calls it made, in order. */
interface CheckEnd {
  status: number | null;
  lines: string[];
  calls: string[];
}

/**
 * A stand-in for colima: `ssh -- grep` prints the dnsmasq upstreams, or fails as grep does on a missing file, and
 * `ssh -- timeout 30 nslookup` answers or times out with the code it is given.
 */
const COLIMA_STAND_IN = [
  'colima() {',
  '  printf \'%s\\n\' "$*" >>"$PROBE_CALLS"',
  '  case "$*" in',
  '    "ssh -- grep ^server= /etc/dnsmasq.d/01-colima.conf")',
  '      [ -n "$PROBE_UPSTREAMS" ] || { echo "grep: no such file" >&2; return 2; }',
  "      printf 'server=%s\\n' ${PROBE_UPSTREAMS//,/ } ;;",
  '    "ssh -- timeout 30 nslookup registry-1.docker.io")',
  '      if [ "$PROBE_LOOKUP" = 0 ]; then echo "Name: registry-1.docker.io"; else echo ";; connection timed out"; fi',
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

/** The two calls the check makes, in order. */
const CHECK_CALLS = [
  'ssh -- grep ^server= /etc/dnsmasq.d/01-colima.conf',
  'ssh -- timeout 30 nslookup registry-1.docker.io',
];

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

  it("macos.sh's colima start gives the VM the same resolvers", () => {
    deepStrictEqual(
      startResolvers(
        readFileSync(
          path.join(REPOSITORY_ROOT, 'tools', 'remote-target', 'macos.sh'),
          'utf8',
        ),
      ),
      RESOLVERS,
    );
  });

  it('a VM that resolves the registry passes the check, after the upstreams are shown', () => {
    deepStrictEqual(runCheck({upstreams: RESOLVERS, lookupCode: 0}), {
      status: 0,
      lines: ['server=1.1.1.1', 'server=8.8.8.8', 'Name: registry-1.docker.io'],
      calls: CHECK_CALLS,
    });
  });

  it("a VM image without colima's dnsmasq file shows no upstreams, and the lookup still decides", () => {
    deepStrictEqual(runCheck({upstreams: [], lookupCode: 0}), {
      status: 0,
      lines: ['Name: registry-1.docker.io'],
      calls: CHECK_CALLS,
    });
  });

  it("a VM whose lookup times out fails the check with the resolver's error, not the rows' timeouts", () => {
    deepStrictEqual(runCheck({upstreams: RESOLVERS, lookupCode: 124}), {
      status: 1,
      lines: [
        'server=1.1.1.1',
        'server=8.8.8.8',
        ';; connection timed out',
        "::error::colima's VM can't resolve registry-1.docker.io within 30 s, so every pull and build would time out (#5162)",
      ],
      calls: CHECK_CALLS,
    });
  });
});
