import {spawnSync} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {HostChannel, ScriptOutcome, ScriptRequest} from 'lib-host';
import {
  ENVIRONMENT_TAKE_SCRIPT,
  environmentOfRecord,
  environmentTakeRequest,
  RECORD_LIMIT_BYTES,
  recordKeyOf,
  takeEnvironment,
  workspacePathOf,
} from '../../src/connect/environment-take.ts';

const NEVER = new AbortController().signal;

/** The key of the default row's record: `printf '\0Ubuntu\0/home/user/project\0' | sha256sum`. */
const RECORD_KEY =
  '749c0429b0bd9b8bc7be1bb522eda75f271760a1051bda59693e1e5121dfe9e2';

const WORKSPACE = 'vscode-remote://wsl%2Bubuntu/home/user/project';

/** A record of `entries`, each ended by a NUL byte. */
function recordOf(entries: readonly string[]): string {
  return entries.map(each => `${each}\0`).join('');
}

/** A home with a private runtime folder, in which the take script runs under the real `sh`. */
class Distro {
  readonly home: string;
  readonly runtime: string;
  readonly cache: string;

  constructor() {
    this.home = mkdtempSync(path.join(os.tmpdir(), 'environment-take-'));
    this.runtime = path.join(this.home, 'runtime');
    this.cache = path.join(this.home, '.cache', 'remote-oss-wsl');
    mkdirSync(this.runtime, {mode: 0o700});
    chmodSync(this.runtime, 0o700);
  }

  /** Writes a record of `key` in `folder`, mode 0600, `ageSeconds` old, under `suffix`. */
  plant(
    folder: string,
    text: string,
    options: {
      key?: string;
      ageSeconds?: number;
      suffix?: string;
      mode?: number;
    } = {},
  ): string {
    const file = path.join(
      folder,
      `remote-oss-wsl-env-${options.key ?? RECORD_KEY}.${options.suffix ?? 'a1b2c3d4'}`,
    );
    writeFileSync(file, text);
    chmodSync(file, options.mode ?? 0o600);
    const when = Date.now() / 1000 - (options.ageSeconds ?? 0);
    utimesSync(file, when, when);
    return file;
  }

  /** The files left in `folder`. */
  left(folder: string): string[] {
    return readdirSync(folder).sort();
  }

  /** A channel that runs a request's script under `sh` with this home, and `runtimeVariable` as `XDG_RUNTIME_DIR`. */
  channel(runtimeVariable: string | undefined): HostChannel {
    const environment: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: this.home,
    };
    if (runtimeVariable !== undefined) {
      environment.XDG_RUNTIME_DIR = runtimeVariable;
    }
    return {
      runScript: (request, onLine) => {
        const run = spawnSync('sh', ['-c', request.script], {
          env: {...environment, ...request.environment},
          encoding: 'utf8',
        });
        for (const line of run.stdout.split('\n').filter(each => each !== '')) {
          onLine(line);
        }
        return Promise.resolve({kind: 'exited', status: run.status ?? -1});
      },
      copyToHost: () => Promise.reject(new Error('not asked')),
      identity: () => 'Ubuntu',
      platformHint: () => 'linux',
      clientPathOnHost: localFile => Promise.resolve(localFile),
    };
  }

  /** The take's environment and its log, with the setting `using`. */
  async take(
    options: {using?: boolean; runtimeVariable?: string | undefined} = {},
  ): Promise<[Readonly<Record<string, string>> | undefined, string[]]> {
    const lines: string[] = [];
    const runtimeVariable =
      'runtimeVariable' in options ? options.runtimeVariable : this.runtime;
    const environment = await takeEnvironment(
      {
        channel: this.channel(runtimeVariable),
        useShellEnvironment: options.using ?? true,
        log: line => {
          lines.push(line);
        },
      },
      'Ubuntu',
      WORKSPACE,
      NEVER,
    );
    return [environment, lines];
  }

  remove(): void {
    rmSync(this.home, {recursive: true, force: true});
  }
}

/** A channel that answers every script with `lines` and `outcome`. */
function answering(
  lines: readonly string[],
  outcome: ScriptOutcome,
): HostChannel {
  return {
    runScript: (request: ScriptRequest, onLine) => {
      for (const line of lines) {
        onLine(line);
      }
      return Promise.resolve(outcome);
    },
    copyToHost: () => Promise.reject(new Error('not asked')),
    identity: () => 'Ubuntu',
    platformHint: () => 'linux',
    clientPathOnHost: localFile => Promise.resolve(localFile),
  };
}

/** The take of the default row through `channel`, with its log. */
async function takeThrough(
  channel: HostChannel,
  windowWorkspace: string | undefined,
): Promise<[Readonly<Record<string, string>> | undefined, string[]]> {
  const lines: string[] = [];
  const environment = await takeEnvironment(
    {
      channel,
      useShellEnvironment: true,
      log: line => {
        lines.push(line);
      },
    },
    'Ubuntu',
    windowWorkspace,
    NEVER,
  );
  return [environment, lines];
}

describe('remote-wsl shell environment take (D11, card #5226)', () => {
  let distro: Distro;

  beforeEach(() => {
    distro = new Distro();
  });

  afterEach(() => {
    distro.remove();
  });

  it('F-6303 6.1: the key is the SHA-256 of the outer authority, the distro and the path, each ended by NUL', () => {
    deepStrictEqual(
      recordKeyOf('', 'Ubuntu', '/home/user/project'),
      RECORD_KEY,
    );
  });

  it('F-6303 6.1: a fresh private record is taken once: its names without the shell’s own, and the file is gone', async () => {
    distro.plant(
      distro.runtime,
      recordOf([
        'PATH=/home/user/bin:/usr/bin',
        'GREETING=a=b\nsecond line',
        'PWD=/home/user',
        'OLDPWD=/',
        'SHLVL=2',
        '_=/usr/bin/env',
        'WSL_INTEROP=/run/WSL/1_interop',
        'WSLENV=WT_SESSION',
      ]),
    );
    const [environment, lines] = await distro.take();
    deepStrictEqual(
      [environment, lines, distro.left(distro.runtime), await distro.take()],
      [
        {PATH: '/home/user/bin:/usr/bin', GREETING: 'a=b\nsecond line'},
        ['the shell environment: a record of 2 names'],
        [],
        [undefined, ['the shell environment: none, absent']],
      ],
    );
  });

  it('F-6303 BR-11: with useShellEnvironment off the record is deleted and none is given', async () => {
    distro.plant(distro.runtime, recordOf(['NAME=value']));
    const [environment, lines] = await distro.take({using: false});
    deepStrictEqual(
      [environment, lines, distro.left(distro.runtime)],
      [undefined, ['the shell environment: none, disabled'], []],
    );
  });

  it('F-6303 6.1: a record older than 60 s, one not 0600, and one over 1 MiB are deleted and not used', async () => {
    const outcomes: unknown[] = [];
    for (const [text, options] of [
      [recordOf(['NAME=value']), {ageSeconds: 120}],
      [recordOf(['NAME=value']), {mode: 0o644}],
      [recordOf([`NAME=${'x'.repeat(RECORD_LIMIT_BYTES)}`]), {}],
    ] as const) {
      distro.plant(distro.runtime, text, options);
      const [environment, lines] = await distro.take();
      outcomes.push([environment, lines, distro.left(distro.runtime)]);
    }
    deepStrictEqual(outcomes, [
      [undefined, ['the shell environment: none, stale'], []],
      [undefined, ['the shell environment: none, mode'], []],
      [undefined, ['the shell environment: none, size'], []],
    ]);
  });

  it('F-6303 6.1: of two records of the key the newest is used and both are deleted; another key’s is kept', async () => {
    distro.plant(distro.runtime, recordOf(['NAME=old']), {
      ageSeconds: 30,
      suffix: 'older',
    });
    distro.plant(distro.runtime, recordOf(['NAME=new']), {suffix: 'newer'});
    const other = path.basename(
      distro.plant(distro.runtime, recordOf(['NAME=other']), {
        key: 'ab'.repeat(32),
      }),
    );
    const [environment] = await distro.take();
    deepStrictEqual(
      [environment, distro.left(distro.runtime)],
      [{NAME: 'new'}, [other]],
    );
  });

  it('F-6303 6.1: with no runtime folder named, the record in ~/.cache/remote-oss-wsl made 0700 is taken', async () => {
    mkdirSync(distro.cache, {recursive: true, mode: 0o700});
    chmodSync(distro.cache, 0o700);
    distro.plant(distro.cache, recordOf(['NAME=cached']));
    const [environment] = await distro.take({runtimeVariable: undefined});
    deepStrictEqual(
      [environment, distro.left(distro.cache)],
      [{NAME: 'cached'}, []],
    );
  });

  it('F-6303 6.1: a folder that other users may read is not searched, and its record is left alone', async () => {
    chmodSync(distro.runtime, 0o755);
    const planted = distro.plant(distro.runtime, recordOf(['NAME=value']));
    const [environment, lines] = await distro.take();
    deepStrictEqual(
      [environment, lines, existsSync(planted)],
      [undefined, ['the shell environment: none, absent'], true],
    );
  });

  it('F-6303 6.1: a key that is not hexadecimal searches nothing', async () => {
    const lines: string[] = [];
    const run = await distro
      .channel(distro.runtime)
      .runScript(environmentTakeRequest('../*', true, NEVER), line => {
        lines.push(line);
      });
    deepStrictEqual(
      [run, lines],
      [{kind: 'exited', status: 0}, ['none absent']],
    );
  });

  it('F-6303 6.1: the take script exits 0 and prints one line', () => {
    const run = spawnSync('sh', ['-c', ENVIRONMENT_TAKE_SCRIPT], {
      env: {PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: distro.home},
      encoding: 'utf8',
    });
    deepStrictEqual([run.status, run.stdout], [0, 'none absent\n']);
  });

  it('F-6303 6.1: a record that does not parse gives none, and its log names no value', async () => {
    const answer = `record ${Buffer.from('NAME=secret-value').toString('base64')}`;
    deepStrictEqual(
      await takeThrough(
        answering([answer], {kind: 'exited', status: 0}),
        WORKSPACE,
      ),
      [undefined, ['the shell environment: none, the record does not parse']],
    );
  });

  it('F-6303 6.1: a take that fails, or prints no answer, gives none', async () => {
    const failed = answering([], {
      kind: 'failed',
      failure: {kind: 'spawnFailed', detail: 'no wsl.exe'},
    });
    const silent = answering(['something else'], {kind: 'exited', status: 0});
    deepStrictEqual(
      [
        await takeThrough(failed, WORKSPACE),
        await takeThrough(silent, WORKSPACE),
      ],
      [
        [undefined, ['the shell environment: none, the take did not run']],
        [undefined, ['the shell environment: none, the take did not run']],
      ],
    );
  });

  it('F-6303 6.1: a window with no workspace, or one whose URI does not parse, takes nothing', async () => {
    const unasked = answering([], {kind: 'exited', status: 0});
    deepStrictEqual(
      [
        await takeThrough(unasked, undefined),
        await takeThrough(unasked, 'not a uri'),
      ],
      [
        [
          undefined,
          ['the shell environment: none, the window has no workspace'],
        ],
        [
          undefined,
          ['the shell environment: none, the window has no workspace'],
        ],
      ],
    );
  });

  it('F-6303 6.1: the workspace path is the URI’s path, decoded', () => {
    deepStrictEqual(
      workspacePathOf(
        'vscode-remote://wsl%2Bubuntu/home/user/my%20project/a.code-workspace',
      ),
      '/home/user/my project/a.code-workspace',
    );
  });

  it('F-6303 6.1: the parser refuses an empty text, a text with no final NUL, a name that is not one, and an entry with no =', () => {
    deepStrictEqual(
      ['', 'NAME=value', recordOf(['1NAME=value']), recordOf(['NAME'])].map(
        environmentOfRecord,
      ),
      [undefined, undefined, undefined, undefined],
    );
  });
});
