import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProgramLookup} from 'lib-host';
import {definedEntries} from '../../src/engine/engine-host.ts';
import type {
  CredentialOperation,
  CredentialRun,
} from '../../src/relays/credential-relay.ts';
import {
  hostGitEnvironment,
  runHostGit,
  runHostGitCredential,
} from '../../src/relays/host-git-credential.ts';

const NEVER = new AbortController().signal;

describe('the host’s Git for the credential relay (card containers-181)', () => {
  it('F-1002 AC-23 (c181-host-git-part): the host’s request has prompts off and none of the editor’s askpass variables', () => {
    deepStrictEqual(
      hostGitEnvironment({
        PATH: '/usr/bin',
        GIT_ASKPASS: '/editor/askpass.sh',
        SSH_ASKPASS: '/editor/ssh-askpass',
        SSH_ASKPASS_REQUIRE: 'force',
        VSCODE_GIT_ASKPASS_NODE: '/editor/node',
        VSCODE_GIT_ASKPASS_MAIN: '/editor/askpass-main.js',
        VSCODE_GIT_ASKPASS_EXTRA_ARGS: '',
        VSCODE_GIT_IPC_HANDLE: '/tmp/git.sock',
        GIT_TERMINAL_PROMPT: '1',
        HOME: '/home/u',
        UNSET: undefined,
      }),
      {PATH: '/usr/bin', HOME: '/home/u', GIT_TERMINAL_PROMPT: '0'},
    );
  });

  describe('run by the host’s real Git', function () {
    this.timeout(30_000);
    let folder = '';

    /** The store's path as Git's configuration reads it: forward slashes, whatever the client. */
    function storePath(): string {
      return path.join(folder, 'store').replaceAll('\\', '/');
    }

    /** The configuration text that names the store as the host's one helper. */
    function configText(): string {
      return `[credential]\n\thelper = store --file ${storePath()}\n`;
    }

    /** Runs `operation` on the host, in a folder of its own, with the host's own Git configuration file. */
    function hostRun(
      operation: CredentialOperation,
      input: string,
      changes: Readonly<Record<string, string>> = {},
      cancellation: AbortSignal = NEVER,
    ): Promise<CredentialRun> {
      return runHostGitCredential(operation, input, cancellation, {
        home: folder,
        environment: {
          ...definedEntries(process.env),
          GIT_CONFIG_GLOBAL: path.join(folder, 'config'),
          GIT_CONFIG_NOSYSTEM: '1',
          ...changes,
        },
      });
    }

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'host-git-'));
      writeFileSync(path.join(folder, 'config'), configText());
    });

    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    const REQUEST = 'protocol=https\nhost=example.invalid\n';
    const CREDENTIAL = `${REQUEST}username=user\npassword=secret\n`;

    it('F-1002 AC-22 (c181-host-git-part): approve stores a credential in the host’s helper, fill returns it, and reject removes it again', async () => {
      const approved = await hostRun('approve', CREDENTIAL);
      const filled = await hostRun('fill', REQUEST);
      const rejected = await hostRun('reject', CREDENTIAL);
      const gone = await hostRun('fill', REQUEST);
      deepStrictEqual(
        [
          approved.status,
          filled.status,
          filled.stdout.replaceAll('\r\n', '\n'),
          rejected.status,
          gone.status,
        ],
        [0, 0, CREDENTIAL, 0, 128],
      );
    });

    it('F-1002 AC-23 (c181-host-git-part): a fill the host has no credential for fails with 128 and the host’s terminal-prompts-disabled line, whatever askpass program the editor’s environment names', async () => {
      const missing = path.join(folder, 'no-such-askpass');
      const result = await hostRun('fill', REQUEST, {
        GIT_ASKPASS: missing,
        GIT_TERMINAL_PROMPT: '1',
      });
      deepStrictEqual(
        [
          result.status,
          result.stdout,
          result.stderr.includes('terminal prompts disabled'),
          result.stderr.includes(missing),
        ],
        [128, '', true, false],
      );
    });

    it('F-1002 AC-32 (c181-host-git-part): the host’s configuration is read per request, so a helper removed and restored changes the next fill', async () => {
      await hostRun('approve', CREDENTIAL);
      const config = path.join(folder, 'config');
      writeFileSync(config, '');
      const removed = await hostRun('fill', REQUEST);
      writeFileSync(config, configText());
      const restored = await hostRun('fill', REQUEST);
      deepStrictEqual([removed.status, restored.status], [128, 0]);
    });

    it('F-1002 7.E4 (c181-host-git-part): a host with no git answers with no status and says why', async () => {
      const result = await runHostGitCredential('fill', REQUEST, NEVER, {
        home: folder,
        environment: {PATH: path.join(folder, 'nowhere')},
      });
      deepStrictEqual(
        [result.status, result.stdout, result.stderr.length > 0],
        [null, '', true],
      );
    });

    it('F-1002 7.E4 (c181-host-git-part): a helper that prints more than the cap on its error output is cut at the cap', async () => {
      writeFileSync(
        path.join(folder, 'config'),
        "[credential]\n\thelper = !printf '%0400000d' 0 >&2\n",
      );
      const result = await hostRun('fill', REQUEST);
      deepStrictEqual(result.stderr.length, 256 * 1024);
    });

    it('F-1002 7.E4 (c181-host-git-part): a request cancelled before it ran ends with no status', async () => {
      const cancelled = new AbortController();
      cancelled.abort();
      deepStrictEqual(
        (await hostRun('fill', REQUEST, {}, cancelled.signal)).status,
        null,
      );
    });
  });
});

describe('the host’s Git by absolute path on Windows (card #5285)', () => {
  /** A Windows client whose files are `files`. */
  function windows(files: string[]): ProgramLookup {
    return {windows: true, isFile: file => files.includes(file)};
  }

  /** Runs `git version` on a Windows client over `files` with the `PATH` `searchPath`. */
  function runOver(
    searchPath: string,
    files: string[],
  ): Promise<CredentialRun> {
    return runHostGit(
      ['version'],
      '',
      NEVER,
      {home: tmpdir(), environment: {PATH: searchPath}, milliseconds: 5000},
      windows(files),
    );
  }

  it('a git that no folder of the PATH holds is a failure at once, and nothing is started', async () => {
    deepStrictEqual(await runOver('C:\\G', []), {
      status: null,
      stdout: '',
      stderr: 'git was not found on PATH',
    });
  });

  it('the git that a folder of the PATH holds is started by its absolute path', async () => {
    const result = await runOver('C:\\G', ['C:\\G\\git.exe']);
    deepStrictEqual(
      [result.status, result.stderr.includes('C:\\G\\git.exe')],
      [null, true],
    );
  });

  it('the current folder is not searched: a git there is not the one started', async () => {
    const result = await runOver('.;C:\\G', ['.\\git.exe', 'C:\\G\\git.exe']);
    deepStrictEqual(
      [
        result.stderr.includes('C:\\G\\git.exe'),
        result.stderr.includes('.\\git.exe'),
      ],
      [true, false],
    );
  });
});
