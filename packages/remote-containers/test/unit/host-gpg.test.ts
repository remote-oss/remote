import {deepStrictEqual} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  hostAgentExtraSocket,
  hostKeyringFiles,
} from '../../src/relays/host-gpg.ts';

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
            text: `#!/bin/sh\n[ "$1" = --list-dirs ] || exit 9\ncase "$2" in\n${cases}\nesac\nexit ${String(status)}\n`,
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
      const onlyTrust = await hostKeyringFiles(ports(), NEVER);
      writeFileSync(path.join(home, 'pubring.kbx'), 'keys');
      const both = await hostKeyringFiles(ports(), NEVER);
      await gpgconf({homedir: ''});
      const none = await hostKeyringFiles(ports(), NEVER);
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
      await hostKeyringFiles(
        ports(file => {
          asked.push(file);
          return Promise.resolve(undefined);
        }),
        NEVER,
      );
      deepStrictEqual(asked, [
        path.join(home, 'pubring.kbx'),
        path.join(home, 'trustdb.gpg'),
      ]);
    });
  });
});
