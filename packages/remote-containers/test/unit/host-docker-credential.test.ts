import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir, userInfo} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  dockerHomeOf,
  hostDockerHelperFound,
  readHostDockerConfiguration,
  runHostDockerHelper,
} from '../../src/relays/host-docker-credential.ts';

const NEVER = new AbortController().signal;

describe('the host’s Docker credential helpers and configuration (F-1005 BR-13, BR-16, card #5712)', function () {
  this.timeout(20_000);
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'host-docker-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('F-1005 BR-16: the configuration is the .docker/config.json of the home folder it is given, whatever DOCKER_CONFIG names, and absent when the file is', async () => {
    mkdirSync(path.join(folder, '.docker'));
    writeFileSync(path.join(folder, '.docker', 'config.json'), '{"a":1}');
    const elsewhere = path.join(folder, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'config.json'), '{"b":2}');
    const before = process.env.DOCKER_CONFIG;
    process.env.DOCKER_CONFIG = elsewhere;
    try {
      deepStrictEqual(
        [
          await readHostDockerConfiguration(folder),
          await readHostDockerConfiguration(path.join(folder, 'nobody')),
        ],
        ['{"a":1}', undefined],
      );
    } finally {
      if (before === undefined) {
        delete process.env.DOCKER_CONFIG;
      } else {
        process.env.DOCKER_CONFIG = before;
      }
    }
  });

  describeHostScriptRuns('run as the host runs them', () => {
    /** Makes the executable `relative` below the folder, with `text` as its content, and the folders above it. */
    async function program(relative: string, text: string): Promise<void> {
      await localChannel({identity: 'here', platform: 'linux'}).runScript(
        {
          script:
            'mkdir -p "$(dirname "$PROGRAM_FILE")" && cat > "$PROGRAM_FILE" && chmod 755 "$PROGRAM_FILE"',
          interpreter: 'posixShell',
          environment: {PROGRAM_FILE: path.join(folder, relative)},
          input: {kind: 'text', text},
          cancellation: NEVER,
        },
        () => undefined,
      );
    }

    /** A helper program named `docker-credential-<name>` that prints its argument, its input and exits `status`. */
    function helper(name: string, status: number): Promise<void> {
      return program(
        `docker-credential-${name}`,
        `#!/bin/sh\nprintf '%s:' "$1"\nIFS= read -r line\nprintf '%s' "$line"\nexit ${String(status)}\n`,
      );
    }

    /** Runs the helper `name` with the folder on its `PATH`. */
    function run(name: string, operation: 'get' | 'list' = 'get') {
      return runHostDockerHelper({name, operation, input: 'r.example'}, NEVER, {
        home: folder,
        environment: {PATH: folder},
      });
    }

    it('F-1005 AC-18: a helper on the PATH runs with the subcommand as its argument and the request on its standard input, and its output and status come back', async () => {
      await helper('fixture', 0);
      deepStrictEqual(await run('fixture', 'list'), {
        status: 0,
        stdout: 'list:r.example',
        stderr: '',
      });
    });

    it('F-1005 AC-18: a helper that exits with a status other than 0 comes back with that status and its output', async () => {
      await helper('failing', 1);
      deepStrictEqual(await run('failing'), {
        status: 1,
        stdout: 'get:r.example',
        stderr: '',
      });
    });

    it('F-1005 BR-13: a helper that is interrupted before it ends comes back with no status, and is not taken for a helper that is missing', async () => {
      await helper('fixture', 0);
      const interrupted = await runHostDockerHelper(
        {name: 'fixture', operation: 'get', input: 'r'},
        AbortSignal.abort(),
        {home: folder, environment: {PATH: folder}},
      );
      deepStrictEqual(interrupted?.status, null);
    });

    it('F-1005 AC-44: a helper that no folder of the PATH holds is nothing', async () => {
      deepStrictEqual(await run('absent'), undefined);
    });

    it('F-1005 AC-44 (c5952-found-here): a helper whose program is a file of a folder of the PATH is found, one that no folder holds is not, and a name that is not a plain helper name never is, even where a file of that name exists', async () => {
      await helper('fixture', 0);
      await program('docker-credential-a b', '#!/bin/sh\n');
      const host = {home: folder, environment: {PATH: folder}};
      deepStrictEqual(
        [
          await hostDockerHelperFound('fixture', host),
          await hostDockerHelperFound('absent-prog', host),
          await hostDockerHelperFound('a b', host),
          await hostDockerHelperFound('../x', host),
          await hostDockerHelperFound('', host),
        ],
        [true, false, false, false, false],
      );
    });

    it('F-1005 AC-44: a name that is not a plain helper name is never run, even where a program of that name exists', async () => {
      const marker = path.join(folder, 'ran');
      const names = ['', '../x', 'sub/x', 'a b', 'a;b', 'fixture\n', '$(x)'];
      for (const name of names) {
        await program(
          `docker-credential-${name}`,
          `#!/bin/sh\n: > '${marker}'\n`,
        );
      }
      const results = [];
      for (const name of names) {
        results.push(await run(name));
      }
      deepStrictEqual(
        [results, existsSync(marker)],
        [names.map(() => undefined), false],
      );
    });
  });
});

describe('whether the host’s Docker credential helper is found, by a lookup the row gives (F-1005 AC-44, card #5952)', () => {
  const host = {home: tmpdir(), environment: {PATH: '/opt/bin:/usr/bin'}};

  it('F-1005 AC-44 (c5952-found-lookup): the program docker-credential-<name> of a plain name is asked of the lookup, in each folder of the PATH, and found where the lookup has it', async () => {
    const asked: string[] = [];
    const lookup = {
      windows: false,
      isFile: (file: string) => {
        asked.push(file);
        return file === '/usr/bin/docker-credential-desktop';
      },
    };
    const found = await hostDockerHelperFound('desktop', host, lookup);
    const askedFirst = [...asked];
    deepStrictEqual(
      [
        found,
        askedFirst,
        await hostDockerHelperFound('absent-prog', host, lookup),
        await hostDockerHelperFound('a/b', host, lookup),
      ],
      [
        true,
        [
          '/opt/bin/docker-credential-desktop',
          '/usr/bin/docker-credential-desktop',
        ],
        false,
        false,
      ],
    );
  });

  it('F-1005 AC-44 (c5952-found-lookup-windows): on Windows it is the program the PATH holds as an .exe, and a missing one is not found', async () => {
    const lookup = {
      windows: true,
      isFile: (file: string) => file === 'C:\\D\\docker-credential-desktop.exe',
    };
    const windowsHost = {home: tmpdir(), environment: {PATH: 'C:\\D'}};
    deepStrictEqual(
      [
        await hostDockerHelperFound('desktop', windowsHost, lookup),
        await hostDockerHelperFound('absent-prog', windowsHost, lookup),
      ],
      [true, false],
    );
  });
});

describe('the host’s Docker credential helpers on Windows (F-1005 AC-23, card #5712)', () => {
  it('F-1005 AC-23: a helper that no folder of the PATH holds is nothing, and nothing is started', async () => {
    deepStrictEqual(
      await runHostDockerHelper(
        {name: 'desktop', operation: 'get', input: 'r'},
        NEVER,
        {home: tmpdir(), environment: {PATH: 'C:\\D'}},
        {windows: true, isFile: () => false},
      ),
      undefined,
    );
  });
});

describe('the home of the host’s Docker configuration (F-1005 BR-16, BR-17, card #5712)', () => {
  /** The homes of a host whose `USERPROFILE`, or `HOME`, names a folder that is not the user's profile. */
  const homes = {
    environment: () => '/environment-home',
    profile: () => '/profile-home',
  };

  it('F-1005 BR-17: on Windows the folder is the user’s profile, which the window’s USERPROFILE does not move; elsewhere it is the home of the editor’s user, as BR-16 reads it', () => {
    deepStrictEqual(
      (['win32', 'linux', 'darwin'] as const).map(platform =>
        dockerHomeOf(platform, homes),
      ),
      ['/profile-home', '/environment-home', '/environment-home'],
    );
  });

  it('F-1005 BR-17: in a process whose USERPROFILE and HOME name a scratch folder, the Windows rule with the account’s own home gives the real profile', () => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'host-docker-profile-'));
    try {
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `import os from 'node:os';
import {dockerHomeOf} from ${JSON.stringify(new URL('../../src/relays/host-docker-credential.ts', import.meta.url).href)};
process.stdout.write(dockerHomeOf('win32', {environment: () => os.homedir(), profile: () => os.userInfo().homedir}));`,
        ],
        {
          encoding: 'utf8',
          env: {...process.env, USERPROFILE: scratch, HOME: scratch},
        },
      );
      deepStrictEqual(
        [child.status, child.stdout, child.stdout === scratch],
        [0, userInfo().homedir, false],
        child.stderr,
      );
    } finally {
      rmSync(scratch, {recursive: true, force: true});
    }
  });

  it('F-1005 BR-17: a platform other than Windows never asks for the profile, which a host with no passwd entry would refuse', () => {
    deepStrictEqual(
      dockerHomeOf('linux', {
        environment: () => '/environment-home',
        profile: () => {
          throw new Error('no passwd entry');
        },
      }),
      '/environment-home',
    );
  });
});
