/**
 * @fileoverview remote-target: the checks the command makes before any SSH, its SSH config, the console session it
 * reads from `query user`, the commands it sends the target and the exit codes it gives.
 */

import {deepStrictEqual, strictEqual} from 'node:assert';
import {spawn, spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {launchesOf, type Launch} from './acceptance-launches.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  commitRefusal,
  consoleOwnerRefusal,
  consoleSessionOf,
  endOf,
  EXIT_CODES,
  type GitOutcome,
  launchRefusal,
  parsedArguments,
  PUBLIC_REPOSITORY,
  runIdOf,
  sessionRefusal,
  sshConfigText,
  targetCommand,
  type TargetEntry,
  targetOf,
  tokenNames,
} from './remote-target.ts';

/** A target as a targets file gives it, with placeholders for its address and keys. */
const ENTRY: TargetEntry = {
  system: 'windows',
  host: 'target.example',
  user: 'runner',
  hostKey: 'ssh-ed25519 AAAAPLACEHOLDER',
  identity: '/keys/id_target',
  bundle: 'C:\\bundle\\wsl',
  minutes: 90,
};

/** A macOS target as a targets file gives it: no bundle, and its image's version file. */
const MAC_ENTRY: TargetEntry = {
  system: 'macos',
  host: 'mac.example',
  user: 'runner',
  hostKey: 'ssh-ed25519 AAAAPLACEHOLDER',
  identity: '/keys/id_target',
  imageVersionFile: '/Library/lab/image-version.txt',
  minutes: 90,
};

/** The macOS target with the file that pins its engine's disk image. */
const PINNED_MAC_ENTRY: TargetEntry = {
  ...MAC_ENTRY,
  engineImageSums: '/Library/lab/SHA256SUMS',
};

/** `query user` on a target whose account `runner` is logged on at the console, and another user disconnected. */
const LISTING = [
  ' USERNAME              SESSIONNAME        ID  STATE   IDLE TIME  LOGON TIME',
  ' runner                console             1  Active      none   12/3/2026 4:48 PM',
  ' other                                     2  Disc           5   12/3/2026 4:50 PM',
].join('\r\n');

const MAIN_TIP = 'a'.repeat(40);
const BRANCH_TIP = 'b'.repeat(40);
const ANCESTOR = 'c'.repeat(40);
const STRANGER = 'd'.repeat(40);

/** A git that knows main's tip and a branch's, holds main's objects when `hasMain`, and has ANCESTOR under main. */
function gitStandIn(
  hasMain: boolean,
  calls: string[],
  listed = true,
): (parameters: readonly string[]) => GitOutcome {
  return parameters => {
    calls.push(parameters.join(' '));
    switch (parameters[0]) {
      case 'ls-remote':
        return listed
          ? {
              status: 0,
              stdout: `${MAIN_TIP}\trefs/heads/main\n${BRANCH_TIP}\trefs/heads/proof/b-mutant-1\n`,
            }
          : {status: 128, stdout: ''};
      case 'cat-file':
        return {status: hasMain ? 0 : 1, stdout: ''};
      case 'merge-base':
        return {status: parameters[2] === ANCESTOR ? 0 : 1, stdout: ''};
      default:
        return {status: 0, stdout: ''};
    }
  };
}

/**
 * pwsh that loads windows.ps1's own codes and its Invoke-Launches from the parsed script ($env:PROBE_SCRIPT), with
 * stand-ins for the console and for pnpm, whose code is each of $env:PROBE_COUNTS in turn, and prints the codes by name
 * and the task's code for each count, as JSON.
 */
const WINDOWS_PROBE = [
  'Set-StrictMode -Version 2.0',
  '$tree = [Management.Automation.Language.Parser]::ParseFile($env:PROBE_SCRIPT, [ref]$null, [ref]$null)',
  '$codes = [ordered]@{}',
  'foreach ($statement in $tree.EndBlock.Statements) {',
  "  if ($statement -is [Management.Automation.Language.AssignmentStatementAst] -and $statement.Left.ToString() -cmatch '^\\$([A-Z_]+)$') {",
  '    $codes[$Matches[1]] = [int]$statement.Right.ToString()',
  '    Set-Variable -Name $Matches[1] -Value $codes[$Matches[1]] -Scope Global',
  '  }',
  '}',
  "$launches = $tree.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-Launches'}, $true)",
  '. ([ScriptBlock]::Create($launches.Extent.Text))',
  'function Add-Console([string]$Text) {}',
  'function Invoke-Logged([string]$Program, [string[]]$Arguments) { $global:StandInCode }',
  "$Launches = 'local'",
  "$ends = @(foreach ($count in $env:PROBE_COUNTS -split ',') { $global:StandInCode = [int]$count; Invoke-Launches })",
  'ConvertTo-Json -Compress -InputObject @{codes = $codes; ends = $ends}',
].join('\n');

/** bash that does the same for macos.sh: its readonly codes, and its run_launches with stand-ins for say and pnpm. */
const MACOS_PROBE = [
  'set -u',
  'constants=$(grep -E \'^readonly [A-Z_]+=[0-9]+( [A-Z_]+=[0-9]+)*$\' "$PROBE_SCRIPT")',
  'eval "$constants"',
  'eval "$(sed -n \'/^run_launches() {$/,/^}$/p\' "$PROBE_SCRIPT")"',
  'say() { :; }',
  'pnpm() { return "$count"; }',
  'launches=local',
  "codes=$(echo \"${constants#readonly }\" | tr ' ' '\\n' | sed 's/^\\([A-Z_]*\\)=\\(.*\\)$/\"\\1\":\\2/' | paste -sd, -)",
  "ends=''",
  'for count in ${PROBE_COUNTS//,/ }; do',
  '  run_launches',
  '  end=$?',
  '  ends=$ends${ends:+,}$end',
  'done',
  'printf \'{"codes":{%s},"ends":[%s]}\\n\' "$codes" "$ends"',
].join('\n');

/** Each target's script, and the shell that runs its probe. */
const TARGET_SCRIPTS = [
  {
    script: 'windows.ps1',
    shell: 'pwsh',
    shellArguments: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      WINDOWS_PROBE,
    ],
  },
  {script: 'macos.sh', shell: 'bash', shellArguments: ['-c', MACOS_PROBE]},
];

/** A runner launch of the local suite with `fields` added. */
function launchWith(fields: Partial<Launch>): Launch {
  return {label: 'probe', runner: 'runner', suite: 'suite-local', ...fields};
}

describe('remote-target (#3899)', () => {
  describe('tokens', () => {
    it('names every *_TOKEN variable that is set, GH_TOKEN and GITHUB_TOKEN among them, and no other', () => {
      deepStrictEqual(
        tokenNames({
          PATH: '/bin',
          GITHUB_TOKEN: 'x',
          NPM_TOKEN: '',
          GH_TOKEN: 'y',
          TOKEN_FILE: 'z',
          UNSET_TOKEN: undefined,
        }),
        ['GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN'],
      );
    });
  });

  describe('the targets file', () => {
    it('gives the named target, a Windows one with 90 minutes when it names neither', () => {
      const {minutes, system, ...named} = ENTRY;
      deepStrictEqual(
        [
          minutes,
          system,
          targetOf(JSON.stringify({targets: {pilot: named}}), 'pilot'),
        ],
        [90, 'windows', ENTRY],
      );
    });

    it('gives a macOS target, which has no bundle and a macOS path to its version file', () => {
      deepStrictEqual(
        targetOf(JSON.stringify({targets: {pilot: MAC_ENTRY}}), 'pilot'),
        MAC_ENTRY,
      );
    });

    it("gives a macOS target with the file that pins its engine's disk image", () => {
      deepStrictEqual(
        targetOf(JSON.stringify({targets: {pilot: PINNED_MAC_ENTRY}}), 'pilot'),
        PINNED_MAC_ENTRY,
      );
    });

    it('refuses a missing target, a field of the wrong form, bad minutes, a bad version file and text that is not JSON', () => {
      deepStrictEqual(
        [
          targetOf(JSON.stringify({targets: {}}), 'pilot'),
          targetOf(
            JSON.stringify({targets: {pilot: {...ENTRY, hostKey: 'AAAA'}}}),
            'pilot',
          ),
          targetOf(
            JSON.stringify({targets: {pilot: {...ENTRY, bundle: 'C:\\a"b'}}}),
            'pilot',
          ),
          targetOf(
            JSON.stringify({targets: {pilot: {...ENTRY, minutes: 0}}}),
            'pilot',
          ),
          targetOf(
            JSON.stringify({
              targets: {pilot: {...ENTRY, imageVersionFile: '/version'}},
            }),
            'pilot',
          ),
          typeof targetOf('{', 'pilot') === 'string' &&
            (targetOf('{', 'pilot') as string).startsWith(
              'the targets file is not JSON: ',
            ),
          targetOf(
            JSON.stringify({targets: {pilot: {...ENTRY, system: 'linux'}}}),
            'pilot',
          ),
          targetOf(
            JSON.stringify({
              targets: {pilot: {...MAC_ENTRY, imageVersionFile: 'C:\\v.txt'}},
            }),
            'pilot',
          ),
          targetOf(
            JSON.stringify({
              targets: {pilot: {...ENTRY, engineImageSums: '/SHA256SUMS'}},
            }),
            'pilot',
          ),
          targetOf(
            JSON.stringify({
              targets: {pilot: {...MAC_ENTRY, engineImageSums: 'SHA256SUMS'}},
            }),
            'pilot',
          ),
        ],
        [
          "the targets file has no target 'pilot'",
          "target 'pilot': hostKey is missing or not of the form /^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [A-Za-z0-9+/=]+$/u",
          "target 'pilot': bundle is missing or not of the form /^[A-Za-z]:\\\\[A-Za-z0-9 ._\\\\-]*$/u",
          "target 'pilot': minutes is not a whole number above 0",
          "target 'pilot': imageVersionFile is not a drive path",
          true,
          'target \'pilot\': system is windows or macos, not "linux"',
          "target 'pilot': imageVersionFile is not a macOS path",
          "target 'pilot': engineImageSums is the absolute path of a file on a macOS target",
          "target 'pilot': engineImageSums is the absolute path of a file on a macOS target",
        ],
      );
    });
  });

  describe('the launches', () => {
    it('refuses a launch with each field a later setup serves, naming the field', () => {
      deepStrictEqual(
        [
          launchWith({
            kind: 'plain',
            withExtensions: ['remote-oss.remote-containers'],
          }),
          launchWith({runner: 'runner-remote'}),
          launchWith({wslDistros: true}),
          launchWith({windowsHost: true}),
          launchWith({windowsClient: true}),
          launchWith({sshClient: 'pinned'}),
          launchWith({engine: 'podman'}),
          launchWith({registry: true}),
        ].map(launch => launchRefusal([launch])),
        [
          'needsDevContainerImage',
          'runner-remote',
          'wslDistros',
          'windowsHost',
          'windowsClient',
          'sshClient',
          'engine',
          'registry',
        ].map(
          field =>
            `the launch probe needs ${field}, which a remote target does not set up yet`,
        ),
      );
    });

    it('takes the local launch and the explorer-folders launch of the table', () => {
      strictEqual(
        launchRefusal(
          launchesOf(REPOSITORY_ROOT).filter(launch =>
            ['local', 'explorer-folders'].includes(launch.label),
          ),
        ),
        undefined,
      );
    });
  });

  describe('the commit', () => {
    it('takes a tip of the public repository, with no other git call', () => {
      const calls: string[] = [];
      deepStrictEqual(
        [commitRefusal(BRANCH_TIP, gitStandIn(true, calls)), calls],
        [undefined, [`ls-remote ${PUBLIC_REPOSITORY}`]],
      );
    });

    it("takes an ancestor of main's tip, fetching main first when its objects are missing", () => {
      const calls: string[] = [];
      deepStrictEqual(
        [commitRefusal(ANCESTOR, gitStandIn(false, calls)), calls],
        [
          undefined,
          [
            `ls-remote ${PUBLIC_REPOSITORY}`,
            `cat-file -e ${MAIN_TIP}^{commit}`,
            `fetch --quiet ${PUBLIC_REPOSITORY} refs/heads/main`,
            `merge-base --is-ancestor ${ANCESTOR} ${MAIN_TIP}`,
          ],
        ],
      );
    });

    it('refuses a commit the public repository does not have, a short sha, and a failed listing', () => {
      deepStrictEqual(
        [
          commitRefusal(STRANGER, gitStandIn(true, [])),
          commitRefusal('abc1234', gitStandIn(true, [])),
          commitRefusal(STRANGER, gitStandIn(true, [], false)),
        ],
        [
          `${STRANGER} is neither a tip on ${PUBLIC_REPOSITORY} nor an ancestor of its main branch, so the target cannot fetch it`,
          "--commit takes a full sha, not 'abc1234'",
          `git ls-remote ${PUBLIC_REPOSITORY} failed`,
        ],
      );
    });
  });

  describe('SSH', () => {
    it('runs with the pinned key alone, batch mode, the target key only, and nothing forwarded or sent', () => {
      strictEqual(
        sshConfigText(ENTRY, '/run/known_hosts'),
        [
          'Host remote-target',
          '  HostName target.example',
          '  User runner',
          '  IdentityFile /keys/id_target',
          '  IdentitiesOnly yes',
          '  IdentityAgent none',
          '  BatchMode yes',
          '  StrictHostKeyChecking yes',
          '  HostKeyAlias remote-target',
          '  UserKnownHostsFile /run/known_hosts',
          '  GlobalKnownHostsFile none',
          '  ForwardAgent no',
          '  ForwardX11 no',
          '  ClearAllForwardings yes',
          '  ConnectTimeout 15',
          '  ServerAliveInterval 15',
          '  ServerAliveCountMax 4',
          '  LogLevel ERROR',
          '',
        ].join('\n'),
      );
    });
  });

  describe('the Windows bundle', () => {
    it("pins the buildx release platform.yml installs for the Windows CLI, with platform.yml's sha256", () => {
      const script = readFileSync(
        path.join(REPOSITORY_ROOT, 'tools', 'remote-target', 'windows.ps1'),
        'utf8',
      );
      const workflow = parseYaml(
        readFileSync(
          path.join(REPOSITORY_ROOT, '.github', 'workflows', 'platform.yml'),
          'utf8',
        ),
      ) as {
        jobs: Record<string, {steps?: Array<{name?: string; run?: string}>}>;
      };
      const install =
        Object.values(workflow.jobs)
          .flatMap(entry => entry.steps ?? [])
          .find(
            step => step.name === "Docker's buildx plugin for the Windows CLI",
          )?.run ?? '';
      deepStrictEqual(
        {
          file:
            /^\$BuildxFile = 'win\/(.+)'$/mu.exec(script)?.[1] ??
            'none in windows.ps1',
          sha256:
            /^\$BuildxPin = '(.+)'$/mu.exec(script)?.[1] ??
            'none in windows.ps1',
        },
        {
          file:
            /\/(buildx-v[^/']+)'/u.exec(install)?.[1] ?? 'none in platform.yml',
          sha256:
            /\$hash -ne '([\da-f]{64})'/u.exec(install)?.[1] ??
            'none in platform.yml',
        },
      );
    });
  });

  describe('the console session', () => {
    it("reads the account's console session from query user, in any case and with the current session's mark", () => {
      deepStrictEqual(
        [
          consoleSessionOf(LISTING, 'Runner'),
          consoleSessionOf(LISTING.replace(' runner ', '>runner '), 'runner'),
        ],
        [
          {id: 1, state: 'Active'},
          {id: 1, state: 'Active'},
        ],
      );
    });

    it('refuses an account with no console session, or one that is not Active, and takes an Active one', () => {
      deepStrictEqual(
        [
          sessionRefusal(LISTING, 'other'),
          sessionRefusal(LISTING.replace('Active', 'Disc  '), 'runner'),
          sessionRefusal(LISTING, 'runner'),
        ],
        [
          'the account other has no console session, so no desktop for the editor',
          "the account runner's console session 1 is Disc, not Active",
          undefined,
        ],
      );
    });

    it("takes a Mac whose console is the account's, and refuses one at the login window or another user's", () => {
      deepStrictEqual(
        [
          consoleOwnerRefusal('runner\n', 'runner'),
          consoleOwnerRefusal('root\n', 'runner'),
        ],
        [
          undefined,
          "the console is root's, not the account runner's (root's at the login window), so there is no desktop for the editor",
        ],
      );
    });
  });

  describe('the target', () => {
    it('runs a phase with the run id, and the run phase with its commit, launches, bundle and minutes', () => {
      const fields = {
        commit: MAIN_TIP,
        launches: 'local',
        target: 'pilot',
        entry: ENTRY,
      };
      const common =
        'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File remote-target\\incoming\\20261203T224945Z-aaaaaaaa.ps1';
      deepStrictEqual(
        [
          targetCommand('run', '20261203T224945Z-aaaaaaaa', fields),
          targetCommand('cancel', '20261203T224945Z-aaaaaaaa', fields),
        ],
        [
          `${common} -Phase run -RunId 20261203T224945Z-aaaaaaaa -Commit ${MAIN_TIP} -Launches "local" -Target pilot -Bundle "C:\\bundle\\wsl" -ImageVersionFile "" -Minutes 90`,
          `${common} -Phase cancel -RunId 20261203T224945Z-aaaaaaaa`,
        ],
      );
    });

    it("runs a macOS target's phases with bash, its run phase with the commit, launches, version file and minutes", () => {
      const fields = {
        commit: MAIN_TIP,
        launches: 'local',
        target: 'mac',
        entry: MAC_ENTRY,
      };
      const common =
        '/bin/bash remote-target/incoming/20261203T224945Z-aaaaaaaa.sh';
      deepStrictEqual(
        [
          targetCommand('run', '20261203T224945Z-aaaaaaaa', fields),
          targetCommand('cancel', '20261203T224945Z-aaaaaaaa', fields),
        ],
        [
          `${common} --phase run --run-id 20261203T224945Z-aaaaaaaa --commit ${MAIN_TIP} --launches 'local' --target mac --image-version-file '/Library/lab/image-version.txt' --engine-image-sums '' --minutes 90`,
          `${common} --phase cancel --run-id 20261203T224945Z-aaaaaaaa`,
        ],
      );
    });

    it("names the run by its UTC start and the commit's first eight characters", () => {
      strictEqual(
        runIdOf(MAIN_TIP, new Date('2026-12-03T22:49:45.123Z')),
        '20261203T224945Z-aaaaaaaa',
      );
    });

    it("passes 0 on, and gives the target's own codes and a lost session each a line", () => {
      deepStrictEqual([0, 1, 255, null, 65, 75, 124, 126].map(endOf), [
        {code: 0},
        {
          code: 1,
          line: "the launches failed, or the target's task or job failed before they ended",
        },
        {
          code: EXIT_CODES.connectionLost,
          line: 'the SSH session was lost before the target ended the run',
        },
        {
          code: EXIT_CODES.connectionLost,
          line: 'the SSH session was lost before the target ended the run',
        },
        {code: 65, line: 'the target refused the run'},
        {code: 75, line: 'the target is busy with another run'},
        {code: 124, line: 'the run passed its minutes'},
        {code: 126, line: "the target's task ended with no exit file"},
      ]);
    });
  });

  for (const {script, shell, shellArguments} of TARGET_SCRIPTS) {
    describe(`the target's ${script}, in ${shell}`, function () {
      this.timeout(60_000);

      /** The launches' codes the probe gives the stand-in pnpm: a pass, then counts of failures. */
      const COUNTS = [0, 1, 2, 3, ...Object.values(EXIT_CODES), 255];
      let probe: {codes: Record<string, number>; ends: number[]};

      before(() => {
        const outcome = spawnSync(shell, shellArguments, {
          encoding: 'utf8',
          env: {
            ...process.env,
            PROBE_SCRIPT: path.join(
              REPOSITORY_ROOT,
              'tools',
              'remote-target',
              script,
            ),
            PROBE_COUNTS: COUNTS.join(','),
          },
        });
        probe = JSON.parse(outcome.stdout) as typeof probe;
      });

      it("has the command's codes as its own", () => {
        deepStrictEqual(probe.codes, {
          LAUNCHES_FAILED: EXIT_CODES.launchesFailed,
          REFUSED: EXIT_CODES.targetRefused,
          BUSY: EXIT_CODES.busy,
          TIMED_OUT: EXIT_CODES.timedOut,
          NO_EXIT_FILE: EXIT_CODES.noExitFile,
        });
      });

      it('ends with 0 when the launches passed', () => {
        strictEqual(probe.ends[0], 0);
      });

      it("ends with one code for any count of failed launches, a code none of the command's others take", () => {
        deepStrictEqual(
          {
            ends: [...new Set(probe.ends.slice(1))],
            others: Object.entries(EXIT_CODES)
              .filter(([name]) => name !== 'launchesFailed')
              .filter(([, code]) => code === EXIT_CODES.launchesFailed),
          },
          {ends: [EXIT_CODES.launchesFailed], others: []},
        );
      });
    });
  }

  describe('the command line', () => {
    it('takes the target, the commit and the launches, and refuses anything else', () => {
      const usage =
        'usage: node tools/remote-target.ts --target <name> --commit <sha> --launches <entry>[,<entry>...]';
      deepStrictEqual(
        [
          parsedArguments([
            '--target',
            'pilot',
            '--commit',
            MAIN_TIP,
            '--launches',
            'local',
          ]),
          parsedArguments(['--target', 'pilot', '--other', 'x']),
          parsedArguments(['--target', 'pilot', '--launches', 'local']),
          parsedArguments([
            '--target',
            'pilot',
            '--commit',
            MAIN_TIP,
            '--launches',
            'a&b',
          ]),
          parsedArguments([
            '--target',
            'Pilot',
            '--commit',
            MAIN_TIP,
            '--launches',
            'local',
          ]),
        ],
        [
          {target: 'pilot', commit: MAIN_TIP, launches: 'local'},
          usage,
          usage,
          "--launches takes the harness's entries (letters, digits and :,.+@!_/-), not 'a&b'",
          "--target takes a target's name (a-z, 0-9 and -), not 'Pilot'",
        ],
      );
    });
  });

  describe('the command', function () {
    // Each row starts the command itself, which loads the launch table, as a developer's run does.
    this.timeout(60_000);

    it("runs the launches on the target: the script goes over scp, the run phase over SSH, its output into the run's log, and the run's folder comes back, with the target's code for failed launches", () => {
      const outcome = commandRun({STAND_IN_STATUS: '1'});
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.logLines, outcome.copied],
        [
          EXIT_CODES.launchesFailed,
          [
            'ssh -F <config> remote-target (if not exist remote-target\\incoming mkdir remote-target\\incoming) & query user',
            'scp -F <config> -q <repository>/tools/remote-target/windows.ps1 remote-target:remote-target/incoming/<run>.ps1',
            `ssh -F <config> remote-target powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File remote-target\\incoming\\<run>.ps1 -Phase run -RunId <run> -Commit ${MAIN_TIP} -Launches "local" -Target pilot -Bundle "C:\\bundle\\wsl" -ImageVersionFile "" -Minutes 90`,
            'scp -F <config> -q -r remote-target:remote-target/runs/<run> <runs>/pilot/aaaaaaaa-<time>/target',
          ],
          [
            `remote-target: run <run> of ${MAIN_TIP} on pilot: local`,
            'the launches ran',
            "remote-target: the launches failed, or the target's task or job failed before they ended",
            "remote-target: the run's folder is copied back to <runs>/pilot/aaaaaaaa-<time>/target",
            'remote-target: exit code 1',
          ],
          ['console.log'],
        ],
      );
    });

    it("runs the launches on a macOS target: its console's owner checked, bash's script copied, its run phase with bash", () => {
      const outcome = commandRun({}, [], MAC_ENTRY);
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.logLines.at(-1)],
        [
          0,
          [
            'ssh -F <config> remote-target mkdir -p remote-target/incoming && stat -f%Su /dev/console',
            'scp -F <config> -q <repository>/tools/remote-target/macos.sh remote-target:remote-target/incoming/<run>.sh',
            `ssh -F <config> remote-target /bin/bash remote-target/incoming/<run>.sh --phase run --run-id <run> --commit ${MAIN_TIP} --launches 'local' --target pilot --image-version-file '/Library/lab/image-version.txt' --engine-image-sums '' --minutes 90`,
            'scp -F <config> -q -r remote-target:remote-target/runs/<run> <runs>/pilot/aaaaaaaa-<time>/target',
          ],
          'remote-target: exit code 0',
        ],
      );
    });

    it("checks a pinned Mac's engine disk image against its pin before anything is copied, and passes the pin to the run", () => {
      const outcome = commandRun({}, [], PINNED_MAC_ENTRY);
      deepStrictEqual(
        [outcome.status, outcome.calls.slice(1, 4), outcome.logLines[1]],
        [
          0,
          [
            "ssh -F <config> remote-target shasum -a 256 -c '/Library/lab/SHA256SUMS'",
            'scp -F <config> -q <repository>/tools/remote-target/macos.sh remote-target:remote-target/incoming/<run>.sh',
            `ssh -F <config> remote-target /bin/bash remote-target/incoming/<run>.sh --phase run --run-id <run> --commit ${MAIN_TIP} --launches 'local' --target pilot --image-version-file '/Library/lab/image-version.txt' --engine-image-sums '/Library/lab/SHA256SUMS' --minutes 90`,
          ],
          "remote-target: the engine's disk image matches its pin in /Library/lab/SHA256SUMS",
        ],
      );
    });

    it('refuses a Mac whose engine disk image does not match its pin, before anything is copied', () => {
      const outcome = commandRun(
        {STAND_IN_PIN: 'FAILED'},
        [],
        PINNED_MAC_ENTRY,
      );
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines.at(-1)],
        [
          EXIT_CODES.targetRefused,
          2,
          "remote-target: refused: the engine's disk image does not match its pin in /Library/lab/SHA256SUMS: /cache/image: FAILED",
        ],
      );
    });

    it('refuses a Mac at the login window, before anything is copied', () => {
      const outcome = commandRun({STAND_IN_CONSOLE: 'root'}, [], MAC_ENTRY);
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines.at(-1)],
        [
          EXIT_CODES.refused,
          1,
          "remote-target: refused: the console is root's, not the account runner's (root's at the login window), so there is no desktop for the editor",
        ],
      );
    });

    it('refuses an environment with a token before any git or SSH', () => {
      const outcome = commandRun({GH_TOKEN: 'x', DEPLOY_TOKEN: 'y'});
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          'remote-target: refused: the environment has DEPLOY_TOKEN, GH_TOKEN; no token goes to a target\n',
        ],
      );
    });

    it('refuses a launch a target does not set up yet, naming its field, before any git or SSH', () => {
      const outcome = commandRun({}, ['--launches', 'wsl']);
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          'remote-target: refused: the launch wsl needs wslDistros, which a remote target does not set up yet\n',
        ],
      );
    });

    it('refuses a changed host key, naming the target, before anything is copied', () => {
      const outcome = commandRun({STAND_IN_HOST_KEY: 'changed'});
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines.at(-1)],
        [
          EXIT_CODES.refused,
          1,
          'remote-target: refused: the host key of pilot is not its pinned key',
        ],
      );
    });

    it('refuses an account whose console session is not Active, before anything is copied', () => {
      const outcome = commandRun({STAND_IN_SESSION: 'Disc'});
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines.at(-1)],
        [
          EXIT_CODES.refused,
          1,
          "remote-target: refused: the account runner's console session 1 is Disc, not Active",
        ],
      );
    });

    it('gives a lost session an exit code and a line of its own, and still copies the folder back', () => {
      const outcome = commandRun({STAND_IN_STATUS: '255'});
      deepStrictEqual(
        [outcome.status, outcome.logLines.slice(-3), outcome.copied],
        [
          EXIT_CODES.connectionLost,
          [
            'remote-target: the SSH session was lost before the target ended the run',
            "remote-target: the run's folder is copied back to <runs>/pilot/aaaaaaaa-<time>/target",
            'remote-target: exit code 125',
          ],
          ['console.log'],
        ],
      );
    });

    it('refuses a command line without its three values, before any git or SSH', () => {
      const outcome = commandRun({}, ['--target']);
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          'remote-target: usage: node tools/remote-target.ts --target <name> --commit <sha> --launches <entry>[,<entry>...]\n',
        ],
      );
    });

    it('refuses with no targets file, naming the default one in the home folder, before any git or SSH', () => {
      const outcome = commandRun({REMOTE_TARGET_FILE: undefined});
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          'remote-target: refused: there is no targets file at <home>/.config/remote-target/targets.json\n',
        ],
      );
    });

    it('refuses a target the targets file does not have, before any git or SSH', () => {
      const outcome = commandRun({}, ['--target', 'other']);
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          "remote-target: refused: the targets file has no target 'other'\n",
        ],
      );
    });

    it('refuses a launch the harness does not know, with its own text, before any git or SSH', () => {
      const outcome = commandRun({}, ['--launches', 'nosuch']);
      deepStrictEqual(
        [
          outcome.status,
          outcome.calls,
          outcome.stderr.startsWith(
            'remote-target: refused: unknown launch label(s): nosuch; the known ones: local, ',
          ),
        ],
        [EXIT_CODES.refused, [], true],
      );
    });

    it('refuses a commit that is not a full sha, before any SSH', () => {
      const outcome = commandRun({}, ['--commit', 'main']);
      deepStrictEqual(
        [outcome.status, outcome.calls, outcome.stderr],
        [
          EXIT_CODES.refused,
          [],
          "remote-target: refused: --commit takes a full sha, not 'main'\n",
        ],
      );
    });

    it("gives an unreachable target the lost session's code with ssh's line, and keeps the run's log in the home folder by default", () => {
      const outcome = commandRun({
        STAND_IN_UNREACHABLE: '1',
        REMOTE_TARGET_RUNS: undefined,
      });
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines],
        [
          EXIT_CODES.connectionLost,
          1,
          [
            `remote-target: run <run> of ${MAIN_TIP} on pilot: local`,
            'remote-target: could not reach pilot: ssh: connect to host remote-target port 22: Connection timed out',
          ],
        ],
      );
    });

    it("gives a failed copy of the target's script the lost session's code, before the run phase", () => {
      const outcome = commandRun({STAND_IN_UPLOAD: 'refused'});
      deepStrictEqual(
        [outcome.status, outcome.calls.length, outcome.logLines.at(-1)],
        [
          EXIT_CODES.connectionLost,
          2,
          "remote-target: could not copy the target's script: scp: dest open: Permission denied",
        ],
      );
    });

    it("gives a busy target its code and line, and says when the run's folder is not there to copy back", () => {
      const outcome = commandRun({
        STAND_IN_STATUS: '75',
        STAND_IN_NO_FOLDER: '1',
      });
      deepStrictEqual(
        [outcome.status, outcome.logLines.slice(-3), outcome.copied],
        [
          EXIT_CODES.busy,
          [
            'remote-target: the target is busy with another run',
            "remote-target: the run's folder could not be copied back: scp: remote-target/runs: No such file or directory",
            'remote-target: exit code 75',
          ],
          [],
        ],
      );
    });

    it("cancels on SIGTERM: the run phase's session ends, the target's cancel phase ends the run, and the code is 130", async () => {
      const outcome = await cancelledRun();
      deepStrictEqual(
        [outcome.status, outcome.calls.slice(2)],
        [
          EXIT_CODES.cancelled,
          [
            `ssh -F <config> remote-target powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File remote-target\\incoming\\<run>.ps1 -Phase run -RunId <run> -Commit ${MAIN_TIP} -Launches "local" -Target pilot -Bundle "C:\\bundle\\wsl" -ImageVersionFile "" -Minutes 90`,
            'ssh -F <config> remote-target powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File remote-target\\incoming\\<run>.ps1 -Phase cancel -RunId <run>',
            'scp -F <config> -q -r remote-target:remote-target/runs/<run> <runs>/pilot/aaaaaaaa-<time>/target',
          ],
        ],
      );
    });
  });
});

/** The command's script. */
const COMMAND = path.join(REPOSITORY_ROOT, 'tools', 'remote-target.ts');

/**
 * The stand-ins on the command's PATH, each logging its call: git lists MAIN_TIP as main's tip; ssh answers `query user`
 * with the account's console session in $STAND_IN_SESSION's state, the run phase with a line and $STAND_IN_STATUS (or
 * a wait to be ended when $STAND_IN_WAIT is set), and refuses with a changed host key when $STAND_IN_HOST_KEY is set;
 * scp copies a folder back as one holding console.log.
 */
const COMMAND_STAND_INS: Readonly<Record<string, string>> = Object.fromEntries([
  [
    'git',
    [
      'echo "git $*" >>"$STAND_IN_CALLS"',
      `case "$*" in *ls-remote*) printf '${MAIN_TIP}\\trefs/heads/main\\n';; esac`,
    ].join('\n'),
  ],
  [
    'ssh',
    [
      'echo "ssh $*" >>"$STAND_IN_CALLS"',
      'if [ -n "$STAND_IN_HOST_KEY" ]; then echo "Host key verification failed." >&2; exit 255; fi',
      'if [ -n "$STAND_IN_UNREACHABLE" ]; then echo "ssh: connect to host remote-target port 22: Connection timed out" >&2; exit 255; fi',
      'case "$4" in',
      `  *"query user"*) printf ' USERNAME  SESSIONNAME  ID  STATE\\r\\n runner  console  1  %s  none\\r\\n' "\${STAND_IN_SESSION:-Active}";;`,
      '  *"/dev/console"*) echo "${STAND_IN_CONSOLE:-runner}";;',
      '  *"shasum -a 256 -c"*) echo "/cache/image: ${STAND_IN_PIN:-OK}"; [ -z "$STAND_IN_PIN" ];;',
      '  *"-Phase run"*|*"--phase run"*) echo "the launches ran"; if [ -n "$STAND_IN_WAIT" ]; then echo waiting >"$STAND_IN_CALLS.waiting"; exec sleep 30; fi; exit "${STAND_IN_STATUS:-0}";;',
      '  *"-Phase cancel"*|*"--phase cancel"*) echo "remote-target: cancelled";;',
      'esac',
    ].join('\n'),
  ],
  [
    'scp',
    [
      'echo "scp $*" >>"$STAND_IN_CALLS"',
      'case "$*" in',
      '  *incoming*) if [ -n "$STAND_IN_UPLOAD" ]; then echo "scp: dest open: Permission denied" >&2; exit 1; fi;;',
      '  *" -r "*) if [ -n "$STAND_IN_NO_FOLDER" ]; then echo "scp: remote-target/runs: No such file or directory" >&2; exit 1; fi; for last; do :; done; mkdir -p "$last"; echo console >"$last/console.log";;',
      'esac',
    ].join('\n'),
  ],
]);

/** The folders of one command row: its stand-ins, its targets file, its runs and its call log. */
interface CommandFolders {
  base: string;
  environment: NodeJS.ProcessEnv;
  commandArguments: string[];
}

/**
 * The folders and environment for a row, with `added` over the environment (an undefined value removes the variable)
 * and `extra` after the arguments. The row's folder is the command's home.
 */
function commandFolders(
  added: Readonly<Record<string, string | undefined>>,
  extra: readonly string[],
  entry: TargetEntry = ENTRY,
): CommandFolders {
  const base = mkdtempSync(path.join(tmpdir(), 'remote-target-row-'));
  const standIns = path.join(base, 'bin');
  mkdirSync(standIns);
  for (const [name, text] of Object.entries(COMMAND_STAND_INS)) {
    // the command gives ssh and scp no environment, so the stand-ins read the row's settings from a file
    writeFileSync(
      path.join(standIns, name),
      `#!/bin/bash\n. "$(dirname "$0")/../settings"\n${text}\n`,
    );
    chmodSync(path.join(standIns, name), 0o755);
  }
  const {minutes, ...named} = entry;
  writeFileSync(
    path.join(base, 'targets.json'),
    JSON.stringify({targets: {pilot: {...named, minutes}}}),
  );
  writeFileSync(path.join(base, 'calls'), '');
  const settings = {
    STAND_IN_CALLS: path.join(base, 'calls'),
    ...Object.fromEntries(
      Object.entries(added).filter(
        ([name, value]) => name.startsWith('STAND_IN_') && value !== undefined,
      ),
    ),
  };
  writeFileSync(
    path.join(base, 'settings'),
    Object.entries(settings)
      .map(([name, value]) => `${name}='${value}'\n`)
      .join(''),
  );
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.endsWith('_TOKEN')),
  );
  const environment: NodeJS.ProcessEnv = {
    ...inherited,
    PATH: `${standIns}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: base,
    REMOTE_TARGET_FILE: path.join(base, 'targets.json'),
    REMOTE_TARGET_RUNS: path.join(base, 'runs'),
  };
  for (const [name, value] of Object.entries(added)) {
    if (value === undefined) {
      Reflect.deleteProperty(environment, name);
    } else if (!name.startsWith('STAND_IN_')) {
      environment[name] = value;
    }
  }
  return {
    base,
    environment,
    commandArguments: [
      COMMAND,
      '--target',
      'pilot',
      '--commit',
      MAIN_TIP,
      '--launches',
      'local',
      ...extra,
    ],
  };
}

/** A row's outcome: the exit code, the stand-ins' calls and the run's log, with the row's paths as placeholders. */
interface CommandOutcome {
  status: number | null;
  stderr: string;
  calls: string[];
  logLines: string[];
  copied: string[];
}

/** The outcome of a command that ended, read from the row's folders, which it then removes. */
function outcomeIn(
  folders: CommandFolders,
  status: number | null,
  stderr: string,
): CommandOutcome {
  function placeholders(text: string): string {
    return text
      .replaceAll(REPOSITORY_ROOT, '<repository>')
      .replaceAll(path.join(folders.base, 'runs'), '<runs>')
      .replaceAll(folders.base, '<home>')
      .replace(/(?:\/[\w.-]+)*\/remote-target-\w+\/config/gu, '<config>')
      .replace(/\d{8}T\d{6}Z-aaaaaaaa/gu, '<run>')
      .replace(/aaaaaaaa-\d{8}T\d{6}Z/gu, 'aaaaaaaa-<time>');
  }
  function lines(file: string): string[] {
    return existsSync(file)
      ? placeholders(readFileSync(file, 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
      : [];
  }
  const pilotRuns = path.join(
    folders.environment.REMOTE_TARGET_RUNS ??
      path.join(folders.base, 'remote-target', 'runs'),
    'pilot',
  );
  const runFolder = existsSync(pilotRuns)
    ? path.join(pilotRuns, String(readdirSync(pilotRuns)[0]))
    : folders.base;
  const outcome = {
    status,
    stderr: placeholders(stderr),
    calls: lines(path.join(folders.base, 'calls')).filter(
      line => !line.startsWith('git '),
    ),
    logLines: lines(path.join(runFolder, 'remote-target.log')),
    copied: existsSync(path.join(runFolder, 'target'))
      ? readdirSync(path.join(runFolder, 'target'))
      : [],
  };
  rmSync(folders.base, {recursive: true, force: true});
  return outcome;
}

/** Runs the command to its end on the stand-ins, with `added` over its environment and `extra` arguments. */
function commandRun(
  added: Readonly<Record<string, string | undefined>>,
  extra: readonly string[] = [],
  entry: TargetEntry = ENTRY,
): CommandOutcome {
  const folders = commandFolders(added, extra, entry);
  const ended = spawnSync(process.execPath, folders.commandArguments, {
    env: folders.environment,
    encoding: 'utf8',
  });
  return outcomeIn(folders, ended.status, ended.stderr);
}

/** Starts the command on a run phase that waits, sends it SIGTERM once the run phase has started, and reads its end. */
async function cancelledRun(): Promise<CommandOutcome> {
  const folders = commandFolders({STAND_IN_WAIT: '1'}, []);
  const started = spawn(process.execPath, folders.commandArguments, {
    env: folders.environment,
    stdio: 'ignore',
  });
  const closed = new Promise<number | null>(resolve => {
    started.on('close', resolve);
  });
  const progress = {ended: false};
  void closed.then(() => {
    progress.ended = true;
  });
  const waiting = path.join(folders.base, 'calls.waiting');
  while (!progress.ended && !existsSync(waiting)) {
    await new Promise(resolve => {
      setTimeout(resolve, 100);
    });
  }
  started.kill('SIGTERM');
  const status = await closed;
  return outcomeIn(folders, status, '');
}
