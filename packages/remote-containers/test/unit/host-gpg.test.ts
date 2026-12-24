import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  exportHostKeys,
  hostAgentExtraSocket,
  hostGnupg,
  hostKeyboxdSocket,
  launchHostKeyboxd,
  launchedHostAgent,
} from '../../src/relays/host-gpg.ts';
import {usesKeyboxd} from '../../src/personalization/gpg-agent.ts';

const NEVER = new AbortController().signal;

describe('the host’s GnuPG for the gpg relay (F-1004, brief-personalization §2)', function () {
  this.timeout(20_000);
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'host-gpg-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  describeHostScriptRuns('run as the host runs them', () => {
    /** Makes `gpgconf` print `lines` for `--list-dirs <name>` with status `status`, and nothing for any other name. */
    async function gpgconf(
      answers: Record<string, string>,
      status = 0,
      launchStatus = 0,
    ): Promise<void> {
      const cases = Object.entries(answers)
        .map(([name, text]) => `${name}) printf '%s' '${text}';;`)
        .join('\n');
      await localChannel({identity: 'here', platform: 'linux'}).runScript(
        {
          script: 'cat > "$PROGRAM_FILE" && chmod 755 "$PROGRAM_FILE"',
          interpreter: 'posixShell',
          environment: {PROGRAM_FILE: path.join(folder, 'gpgconf')},
          input: {
            kind: 'text',
            text: `#!/bin/sh\nif [ "$1" = --launch ]; then echo "$2" >> launched; exit ${String(launchStatus)}; fi\n[ "$1" = --list-dirs ] || exit 9\ncase "$2" in\n${cases}\nesac\nexit ${String(status)}\n`,
          },
          cancellation: NEVER,
        },
        () => undefined,
      );
    }

    /** The ports of the host: the folder holds `gpgconf` and is the `PATH`. */
    function ports(read?: (file: string) => Promise<Buffer | undefined>) {
      return {
        host: {home: folder, environment: {PATH: folder}},
        ...(read === undefined ? {} : {readKeyringFile: read}),
      };
    }

    it('F-1004 AC-1: the extra socket is the one absolute line gpgconf prints for it, as it is, colon and percent sign included', async () => {
      await gpgconf({
        'agent-extra-socket': '/run/user/1000/gnupg:a%b/S.gpg-agent.extra\n',
      });
      deepStrictEqual(
        await hostAgentExtraSocket(ports(), NEVER),
        '/run/user/1000/gnupg:a%b/S.gpg-agent.extra',
      );
    });

    it('F-1004 AC-6: a gpgconf that is not there, that fails, or that prints no line, several lines or a path that is not absolute gives no socket', async () => {
      const results: unknown[] = [await hostAgentExtraSocket(ports(), NEVER)];
      for (const [text, status] of [
        ['/a/b\n', 1],
        ['', 0],
        ['/a\n/b\n', 0],
        ['relative/S\n', 0],
      ] as const) {
        await gpgconf({'agent-extra-socket': text}, status);
        results.push(await hostAgentExtraSocket(ports(), NEVER));
      }
      deepStrictEqual(results, [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
    });

    it('F-1004 AC-2, AC-6: the keyring files are those of the folder gpgconf names as the home that exist, in order, and none when it names no home', async () => {
      const home = path.join(folder, 'home');
      mkdirSync(home);
      writeFileSync(path.join(home, 'trustdb.gpg'), 'trust');
      await gpgconf({homedir: `${home}\n`});
      const onlyTrust = (await hostGnupg(ports(), NEVER)).files;
      writeFileSync(path.join(home, 'pubring.kbx'), 'keys');
      const both = (await hostGnupg(ports(), NEVER)).files;
      await gpgconf({homedir: ''});
      const none = (await hostGnupg(ports(), NEVER)).files;
      deepStrictEqual(
        [
          onlyTrust.map(file => [file.name, file.bytes.toString()]),
          both.map(file => [file.name, file.bytes.toString()]),
          none,
        ],
        [
          [['trustdb.gpg', 'trust']],
          [
            ['pubring.kbx', 'keys'],
            ['trustdb.gpg', 'trust'],
          ],
          [],
        ],
      );
    });

    it('F-1004 AC-2: a port that reads the files gets the paths in the home it is told', async () => {
      const home = path.join(folder, 'home');
      await gpgconf({homedir: `${home}\n`});
      const asked: string[] = [];
      await hostGnupg(
        ports(file => {
          asked.push(file);
          return Promise.resolve(undefined);
        }),
        NEVER,
      );
      deepStrictEqual(asked, [
        path.join(home, 'common.conf'),
        path.join(home, 'pubring.kbx'),
        path.join(home, 'pubring.gpg'),
        path.join(home, 'trustdb.gpg'),
      ]);
    });

    it('F-1004 AC-17: with the home folder there, gpgconf is told to launch gpg-agent, once, and the launch is reported', async () => {
      const home = path.join(folder, 'home');
      mkdirSync(home);
      await gpgconf({homedir: `${home}\n`});
      const outcome = await launchedHostAgent(ports(), NEVER);
      deepStrictEqual(
        [outcome, readFileSync(path.join(folder, 'launched'), 'utf8')],
        [{kind: 'launched'}, 'gpg-agent\n'],
      );
    });

    it('F-1004 AC-17: with no home folder nothing is launched and none is made', async () => {
      const home = path.join(folder, 'home');
      await gpgconf({homedir: `${home}\n`});
      const outcome = await launchedHostAgent(ports(), NEVER);
      deepStrictEqual(
        [outcome, existsSync(path.join(folder, 'launched')), existsSync(home)],
        [{kind: 'no-home'}, false, false],
      );
    });

    it('F-1004 AC-17: a gpgconf that names no home, or whose launch fails, is a failure that names why', async () => {
      const home = path.join(folder, 'home');
      mkdirSync(home);
      const none = await launchedHostAgent(ports(), NEVER);
      await gpgconf({homedir: `${home}\n`}, 0, 3);
      const failed = await launchedHostAgent(ports(), NEVER);
      deepStrictEqual(
        [
          none.kind,
          failed.kind,
          'detail' in failed && failed.detail.includes('status 3'),
        ],
        ['failed', 'failed', true],
      );
    });

    it('F-1004 AC-17: a port that says the home folder exists or not decides, whatever the file system holds', async () => {
      await gpgconf({homedir: '/nowhere/gnupg\n'});
      const exists = await launchedHostAgent(
        {...ports(), directoryExists: () => Promise.resolve(true)},
        NEVER,
      );
      deepStrictEqual(exists, {kind: 'launched'});
    });

    it('F-1004 BR-4a, AC-18: a host whose common.conf has a line that reads use-keyboxd is in keyboxd mode and gives only trustdb.gpg, though it has pubring.kbx too, and one without such a line is not and gives both', async () => {
      const home = path.join(folder, 'home');
      mkdirSync(home);
      writeFileSync(path.join(home, 'trustdb.gpg'), 'trust');
      writeFileSync(path.join(home, 'pubring.kbx'), 'keys');
      await gpgconf({homedir: `${home}\n`});
      const modes: Array<[boolean, string[]]> = [];
      for (const text of [undefined, '# use-keyboxd\n', '  use-keyboxd \r\n']) {
        if (text !== undefined) {
          writeFileSync(path.join(home, 'common.conf'), text);
        }
        const read = await hostGnupg(ports(), NEVER);
        modes.push([read.keyboxd, read.files.map(file => file.name)]);
      }
      deepStrictEqual(modes, [
        [false, ['pubring.kbx', 'trustdb.gpg']],
        [false, ['pubring.kbx', 'trustdb.gpg']],
        [true, ['trustdb.gpg']],
      ]);
    });

    it('F-1004 BR-4a: the keyboxd socket is the one absolute line gpgconf prints for it, and none when it prints anything else', async () => {
      await gpgconf({'keyboxd-socket': '/run/user/1000/gnupg/S.keyboxd\n'});
      const found = await hostKeyboxdSocket(ports(), NEVER);
      await gpgconf({'keyboxd-socket': 'relative/S.keyboxd\n'});
      const relative = await hostKeyboxdSocket(ports(), NEVER);
      deepStrictEqual(
        [found, relative],
        ['/run/user/1000/gnupg/S.keyboxd', undefined],
      );
    });

    it('F-1004 BR-4a: starting the host’s keyboxd runs gpgconf with --launch keyboxd', async () => {
      await localChannel({identity: 'here', platform: 'linux'}).runScript(
        {
          script: 'cat > "$PROGRAM_FILE" && chmod 755 "$PROGRAM_FILE"',
          interpreter: 'posixShell',
          environment: {PROGRAM_FILE: path.join(folder, 'gpgconf')},
          input: {
            kind: 'text',
            text: `#!/bin/sh\necho "$*" > "${path.join(folder, 'launched')}"\n`,
          },
          cancellation: NEVER,
        },
        () => undefined,
      );
      await launchHostKeyboxd(ports(), NEVER);
      deepStrictEqual(
        readFileSync(path.join(folder, 'launched'), 'utf8'),
        '--launch keyboxd\n',
      );
    });
    it('F-1004 AC-20: the host’s keys are the armored text of gpg --batch --export, asked with exactly those arguments, and none when it prints nothing or fails', async () => {
      const results: Array<string | undefined> = [];
      for (const [output, status] of [
        ['KEY BLOCK', 0],
        ['', 0],
        ['KEY BLOCK', 2],
      ] as const) {
        await localChannel({identity: 'here', platform: 'linux'}).runScript(
          {
            script: 'cat > "$PROGRAM_FILE" && chmod 755 "$PROGRAM_FILE"',
            interpreter: 'posixShell',
            environment: {PROGRAM_FILE: path.join(folder, 'gpg')},
            input: {
              kind: 'text',
              text: `#!/bin/sh\necho "$*" > "${path.join(folder, 'asked')}"\nprintf '%s' '${output}'\nexit ${String(status)}\n`,
            },
            cancellation: NEVER,
          },
          () => undefined,
        );
        results.push(await exportHostKeys(ports(), NEVER));
      }
      deepStrictEqual(
        [results, readFileSync(path.join(folder, 'asked'), 'utf8')],
        [['KEY BLOCK', undefined, undefined], '--batch --armor --export\n'],
      );
    });
  });

  it('F-1004 BR-4a: only a line that reads use-keyboxd once trimmed puts the host in keyboxd mode', () => {
    deepStrictEqual(
      [
        'use-keyboxd',
        'x\n\tuse-keyboxd\t\ny',
        '# use-keyboxd',
        'use-keyboxd # now',
        'no-use-keyboxd',
        '',
      ].map(usesKeyboxd),
      [true, true, false, false, false, false],
    );
  });
});
