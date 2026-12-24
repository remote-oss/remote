import {deepStrictEqual, strictEqual} from 'node:assert';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {Interpreter} from 'lib-host';
import {
  type BootstrapRequest,
  scriptFor,
  type ScriptParameters,
} from '../../src/index.ts';
import {POWERSHELL_STEPS} from '../../src/scripts/powershell-script.ts';
import {parametersFor} from './fake-host.ts';

/** The key of the CLI's place in the parameters. */
const CLI_PARAMETERS = 'cli';

const GOLDEN_FOLDER = path.join(import.meta.dirname, 'golden');

/** Set to rewrite the golden files from the renderer instead of comparing, after a change meant to show in review. */
const REWRITE = process.env.GOLDEN_REWRITE === '1';

const SINGLE_SCRIPT_STEPS = [
  'probe',
  'install',
  'discard',
  'start',
  'installExtensions',
  'installCli',
  'startCli',
  'stopCli',
  'kill',
  'uninstall',
  'cleanup',
  'heldServer',
] as const;

const STEPWISE_ACTIONS = ['prepare', 'unpack', 'activate'] as const;

function fullParameters(): ScriptParameters {
  const base = parametersFor();
  return {
    ...base,
    installRoot: '/opt/root dir',
    archivePath: '/tmp/a b.tar.gz',
    removeArchive: true,
    installTree: '/srv/tree',
    proxy: {http: 'http://proxy:3128', https: "http://it's:3129"},
    downloader: {useConfigurationFiles: true, timeoutSeconds: 45},
    lock: {method: 'flock', inTemporaryFolder: true, filePrefix: 'lock.u'},
    environmentSetup: '/etc/profile.d/x.sh',
    installUmask: '022',
    cleanup: {kind: 'keepNewest', count: 2},
    start: {
      ...base.start,
      port: '8000-9000',
      licenceAccepted: true,
      graceSeconds: 10800,
      extensions: ['a.b', 'c.d'],
      fileWatcherPollingMilliseconds: 500,
      useHostProxy: true,
      forceDisableUserEnv: true,
      newSession: true,
      requirementsHelper: true,
      socketMode: true,
    },
    [CLI_PARAMETERS]: {
      name: 'codium-abc1230000000000000000000000000000000000',
      dataFolder: '/home/u/.cli',
      stopProcessId: 4242,
    },
  };
}

function goldenRow(
  interpreter: Interpreter,
  file: string,
  request: BootstrapRequest,
  parameters: () => ScriptParameters,
): void {
  it(file, () => {
    const rendered = scriptFor(request, interpreter, parameters());
    const golden = path.join(
      GOLDEN_FOLDER,
      interpreter === 'posixShell' ? 'posix' : 'powershell',
      file,
    );
    if (REWRITE) {
      writeFileSync(golden, rendered);
    }
    strictEqual(rendered, readFileSync(golden, 'utf8'));
  });
}

const PARAMETER_SETS = [
  ['base', parametersFor],
  ['full', fullParameters],
] as const;

describe('the POSIX bootstrap script, as rendered', () => {
  for (const [label, parameters] of PARAMETER_SETS) {
    for (const step of SINGLE_SCRIPT_STEPS) {
      goldenRow(
        'posixShell',
        `${label}-${step}.sh`,
        {installMode: 'singleScript', step},
        parameters,
      );
    }
    for (const step of STEPWISE_ACTIONS) {
      goldenRow(
        'posixShell',
        `${label}-stepwise-${step}.sh`,
        {installMode: 'stepwise', step},
        parameters,
      );
    }
  }
});

describe('the processes the POSIX bootstrap scripts leave running', () => {
  it('#3776: every line that leaves a process running closes descriptor 3, the shell’s own standard error, so it never holds a kubectl exec session open', () => {
    const unclosed: string[] = [];
    for (const [label, parameters] of PARAMETER_SETS) {
      const requests: Array<[string, BootstrapRequest]> = [
        ...SINGLE_SCRIPT_STEPS.map((step): [string, BootstrapRequest] => [
          step,
          {installMode: 'singleScript', step},
        ]),
        ...STEPWISE_ACTIONS.map((step): [string, BootstrapRequest] => [
          `stepwise-${step}`,
          {installMode: 'stepwise', step},
        ]),
      ];
      for (const [name, request] of requests) {
        const lines = scriptFor(request, 'posixShell', parameters()).split(
          '\n',
        );
        for (const line of lines) {
          if (/[^&]&\s*$/.test(line) && !line.includes('3>&-')) {
            unclosed.push(`${label}-${name}: ${line.trim()}`);
          }
        }
      }
    }
    deepStrictEqual(unclosed, []);
  });
});

describe('the PowerShell bootstrap script, as rendered', () => {
  for (const [label, parameters] of PARAMETER_SETS) {
    for (const step of SINGLE_SCRIPT_STEPS.filter(each =>
      POWERSHELL_STEPS.has(each),
    )) {
      goldenRow(
        'powershell',
        `${label}-${step}.ps1`,
        {installMode: 'singleScript', step},
        parameters,
      );
    }
  }
});
