import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {
  RecordingChannel,
  type ScriptEnding,
} from 'lib-host/testing/recording-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  copyGitConfig,
  type HostGitConfig,
} from '../../src/personalization/git-config-copy.ts';
import type {GitConfigSources} from '../../src/personalization/git-config-sources.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {
  addToolTo,
  CONTAINER_VARIABLES,
  restoreVariables,
  setVariable,
} from './container-tools.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;

const RICH =
  '[user]\n\tname = A\n[core]\n\teditor = vim\n[credential]\n\thelper = store\n[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n';

/** What a connection logs when the container already holds a Git configuration file and nothing is written over it. */
const KEPT_MESSAGE = "the container's Git configuration was kept";

describe('the Git configuration copy into the container (card containers-181, F-1001)', () => {
  describeHostScriptRuns('run by a real shell and a real Git', () => {
    let folder = '';
    let remote = '';
    let sink: MemorySink;
    const saved = new Map<string, string | undefined>();

    /** The folder of the container's tools: the ones the scripts use, as links, and a `getent` that names the home. */
    function toolsFolder(): string {
      return path.join(folder, 'tools');
    }

    /** Puts a program named `name` among the container's tools, as the real one found on this machine or as given. */
    function addTool(name: string, text?: string): void {
      addToolTo(toolsFolder(), name, text);
    }

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'git-copy-'));
      remote = path.join(folder, 'remote');
      mkdirSync(remote);
      mkdirSync(toolsFolder());
      for (const name of [
        'sh',
        'id',
        'cut',
        'git',
        'base64',
        'ln',
        'mkdir',
        'chmod',
        'rm',
        'cat',
        'dirname',
      ]) {
        addTool(name);
      }
      addTool(
        'getent',
        `#!/bin/sh\necho "user:x:1000:1000::${remote}:/bin/sh"\n`,
      );
      addTool('ssh', '#!/bin/sh\nexit 0\n');
      for (const name of CONTAINER_VARIABLES) {
        saved.set(name, process.env[name]);
      }
      setVariable('PATH', toolsFolder());
      setVariable('HOME', remote);
      setVariable('GIT_CONFIG_GLOBAL', undefined);
      setVariable('XDG_CONFIG_HOME', undefined);
      setVariable('GIT_CONFIG_NOSYSTEM', '1');
      sink = new MemorySink();
    });

    afterEach(() => {
      restoreVariables(saved);
      rmSync(folder, {recursive: true, force: true});
    });

    /** A host whose files are those given, and whose allow-list file is `signers` at `signersPath`. */
    function hostOf(
      sources: GitConfigSources,
      signers?: {path: string; text: string},
    ): HostGitConfig {
      return {
        home: '/host/home',
        windows: false,
        sources: () => Promise.resolve(sources),
        allowedSignersFile: () => Promise.resolve(signers?.path),
        readAllowList: () =>
          Promise.resolve(
            signers === undefined ? undefined : Buffer.from(signers.text),
          ),
      };
    }

    function read(text: string) {
      return {
        kind: 'read' as const,
        file: '/host/file',
        bytes: Buffer.from(text),
      };
    }

    function copy(host: HostGitConfig, containerXdgHome?: string) {
      return copyGitConfig({
        channel: localChannel({identity: 'here', platform: 'linux'}),
        host,
        containerXdgHome,
        logger: createLogger(sink, {minimumLevel: () => 'trace'}),
        cancellation: NEVER,
      });
    }

    function textOf(...parts: string[]): string | undefined {
      const file = path.join(remote, ...parts);
      return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    }

    function modeOf(...parts: string[]): string {
      return (statSync(path.join(remote, ...parts)).mode & 0o777).toString(8);
    }

    it('F-1001 AC-1, AC-13 (c181-copy-part): a fresh container gets the main file without core.editor and the XDG file as it is, both mode 644 and the remote user’s, and the connection may set the helper', async () => {
      const outcome = await copy(
        hostOf({
          main: read('[core]\r\n\teditor = vim\r\n[user]\r\n\tname = A\r\n'),
          xdgFile: read('[alias]\r\n\tco = checkout\r\n'),
        }),
      );
      deepStrictEqual(
        [
          outcome,
          textOf('.gitconfig'),
          textOf('.config', 'git', 'config'),
          modeOf('.gitconfig'),
          modeOf('.config', 'git', 'config'),
          modeOf('.config'),
          modeOf('.config', 'git'),
          statSync(path.join(remote, '.gitconfig')).uid === process.getuid?.(),
        ],
        [
          {helperAllowed: true},
          '[user]\r\n\tname = A\r\n',
          '[alias]\r\n\tco = checkout\r\n',
          '644',
          '644',
          '755',
          '755',
          true,
        ],
      );
    });

    it('F-1001 AC-2, AC-4, AC-8, AC-35 (c181-copy-part): a file that is there is left as it is, a missing one is copied, and nothing is copied again when both are there', async () => {
      writeFileSync(path.join(remote, '.gitconfig'), '# baked\n');
      const sources = {
        main: read('[user]\n\tname = A\n'),
        xdgFile: read('x\n'),
      };
      await copy(hostOf(sources));
      const first = [textOf('.gitconfig'), textOf('.config', 'git', 'config')];
      writeFileSync(path.join(remote, '.config', 'git', 'config'), '# mine\n');
      await copy(hostOf(sources));
      deepStrictEqual(
        [first, textOf('.gitconfig'), textOf('.config', 'git', 'config')],
        [['# baked\n', 'x\n'], '# baked\n', '# mine\n'],
      );
    });

    it('F-1001 BR-2 (c181-copy-part): a link in the way, even a dangling one, is not written over', async () => {
      symlinkSync(
        path.join(folder, 'nowhere'),
        path.join(remote, '.gitconfig'),
      );
      await copy(hostOf({main: read('m'), xdgFile: {kind: 'absent'}}));
      deepStrictEqual(existsSync(path.join(folder, 'nowhere')), false);
    });

    it('F-1001 AC-43, 6.8 (c181-copy-part): the container’s XDG_CONFIG_HOME replaces the home’s .config for the test and the copy', async () => {
      mkdirSync(path.join(remote, '.config', 'git'), {recursive: true});
      writeFileSync(path.join(remote, '.config', 'git', 'config'), '# image\n');
      const named = path.join(remote, '.xdgr6');
      await copy(
        hostOf({main: {kind: 'absent'}, xdgFile: read('host\n')}),
        named,
      );
      deepStrictEqual(
        [
          readFileSync(path.join(named, 'git', 'config'), 'utf8'),
          textOf('.config', 'git', 'config'),
          textOf('.gitconfig'),
          modeOf('.xdgr6'),
          modeOf('.xdgr6', 'git'),
        ],
        ['host\n', '# image\n', undefined, '755', '755'],
      );
    });

    it('F-1001 AC-9, AC-10 (c181-copy-part): no host file writes nothing and may set the helper; a main file with no identity is copied as any', async () => {
      const none = await copy(
        hostOf({main: {kind: 'absent'}, xdgFile: {kind: 'absent'}}),
      );
      const plain = await copy(
        hostOf({
          main: read('[core]\n\tautocrlf = false\n'),
          xdgFile: {kind: 'absent'},
        }),
      );
      deepStrictEqual(
        [none, plain, textOf('.gitconfig')],
        [
          {helperAllowed: true},
          {helperAllowed: true},
          '[core]\n\tautocrlf = false\n',
        ],
      );
    });

    it('F-1001 AC-17, 6.10, F-0502 AC-16 (c181-copy-part, card #5781): a container without git gets nothing, logs that it has none, keeps the helper from being set, and the connection goes on', async () => {
      rmSync(path.join(toolsFolder(), 'git'));
      const outcome = await copy(hostOf({main: read('m'), xdgFile: read('x')}));
      deepStrictEqual(
        [
          outcome,
          textOf('.gitconfig'),
          textOf('.config', 'git', 'config'),
          sink.lines.map(line => [line.level, line.message]),
        ],
        [
          {helperAllowed: false},
          undefined,
          undefined,
          [
            [
              'info',
              "the container has no git: the host's Git configuration is not copied and no credential helper is set",
            ],
          ],
        ],
      );
    });

    it('F-0502 AC-16, F-1007 AC-20 (c181-copy-part, card #5781): a container with git and both files already there keeps the helper allowed and logs that the configuration was kept', async () => {
      writeFileSync(path.join(remote, '.gitconfig'), 'there\n');
      mkdirSync(path.join(remote, '.config', 'git'), {recursive: true});
      writeFileSync(path.join(remote, '.config', 'git', 'config'), 'there\n');
      const outcome = await copy(hostOf({main: read('m'), xdgFile: read('x')}));
      deepStrictEqual(
        [outcome, sink.lines.map(line => [line.level, line.message])],
        [{helperAllowed: true}, [['info', KEPT_MESSAGE]]],
      );
    });

    it('F-1007 AC-20 (card #5713): with either of the two files there and the host’s copy of it to write, the configuration is kept and logged as such; with neither there and no host file, nothing is logged', async () => {
      writeFileSync(path.join(remote, '.gitconfig'), 'there\n');
      await copy(hostOf({main: read('m'), xdgFile: {kind: 'absent'}}));
      rmSync(path.join(remote, '.gitconfig'));
      mkdirSync(path.join(remote, '.config', 'git'), {recursive: true});
      writeFileSync(path.join(remote, '.config', 'git', 'config'), 'there\n');
      await copy(hostOf({main: {kind: 'absent'}, xdgFile: read('x')}));
      rmSync(path.join(remote, '.config'), {recursive: true});
      const kept = sink.lines.map(line => line.message);
      await copy(hostOf({main: {kind: 'absent'}, xdgFile: {kind: 'absent'}}));
      deepStrictEqual(
        [kept, sink.lines.length],
        [[KEPT_MESSAGE, KEPT_MESSAGE], 2],
      );
    });

    it('F-1001 AC-14, 7.E1 (c181-copy-part): an unreadable main file writes nothing, not the XDG file either, logs one error naming the file, and keeps the helper from being set', async () => {
      const outcome = await copy(
        hostOf({
          main: {
            kind: 'unreadable',
            file: '/host/.gitconfig',
            detail: 'EACCES: permission denied',
          },
          xdgFile: read('x'),
        }),
      );
      deepStrictEqual(
        [
          outcome,
          textOf('.gitconfig'),
          textOf('.config', 'git', 'config'),
          sink.lines
            .filter(line => line.level === 'error')
            .map(line => line.message),
        ],
        [
          {helperAllowed: false},
          undefined,
          undefined,
          [
            'the Git configuration file /host/.gitconfig was not read: EACCES: permission denied',
          ],
        ],
      );
    });

    it('F-1001 AC-16, 7.E3 (c181-copy-part): an unreadable XDG file with a readable main file copies the main file untouched, nothing else, logs the error, and keeps the helper from being set', async () => {
      const outcome = await copy(
        hostOf({
          main: read('[core]\n\teditor = vim\n'),
          xdgFile: {kind: 'unreadable', file: '/host/xdg', detail: 'EACCES'},
        }),
      );
      deepStrictEqual(
        [
          outcome,
          textOf('.gitconfig'),
          textOf('.config', 'git', 'config'),
          sink.lines.filter(line => line.level === 'error').length,
        ],
        [{helperAllowed: false}, '[core]\n\teditor = vim\n', undefined, 1],
      );
    });

    it('F-1001 AC-22, AC-23, AC-36 (c181-copy-part): with ssh, a copied gitconfig brings the allow-list file and the key names it in the container; the next connection touches neither', async () => {
      const host = hostOf(
        {main: read(RICH), xdgFile: {kind: 'absent'}},
        {path: '/host/home/.ssh/allowed_signers', text: 'key one\n'},
      );
      // The allow-list target maps /host/home/.ssh/... under the remote home.
      await copy(host);
      const first = [
        textOf('.ssh', 'allowed_signers'),
        modeOf('.ssh', 'allowed_signers'),
        modeOf('.ssh'),
        textOf('.gitconfig')?.includes(
          `allowedSignersFile = ${path.join(remote, '.ssh', 'allowed_signers')}`,
        ),
      ];
      writeFileSync(path.join(remote, '.ssh', 'allowed_signers'), 'edited\n');
      await copy(host);
      deepStrictEqual(
        [first, textOf('.ssh', 'allowed_signers')],
        [['key one\n', '644', '755', true], 'edited\n'],
      );
    });

    it('F-1001 AC-24 (c181-copy-part): with no ssh in the container the host’s allow-list file is neither asked for nor read, so its bytes are never sent', async () => {
      rmSync(path.join(toolsFolder(), 'ssh'));
      const asked: string[] = [];
      const host = hostOf(
        {main: read(RICH), xdgFile: {kind: 'absent'}},
        {path: '/host/home/.ssh/allowed_signers', text: 'key one\n'},
      );
      await copy({
        ...host,
        allowedSignersFile: cancellation => {
          asked.push('named');
          return host.allowedSignersFile(cancellation);
        },
        readAllowList: file => {
          asked.push('read');
          return host.readAllowList(file);
        },
      });
      deepStrictEqual(
        [
          asked,
          existsSync(path.join(remote, '.ssh')),
          textOf('.gitconfig') !== undefined,
        ],
        [[], false, true],
      );
    });

    it('F-1001 AC-41 (c181-copy-part): an allow-list file whose folder cannot be made is skipped with a line that names the folder, and one whose target is already there is skipped with none', async () => {
      const outside = path.join(folder, 'other');
      chmodSync(folder, 0o555);
      const host = hostOf(
        {main: read(RICH), xdgFile: {kind: 'absent'}},
        {path: '/host/other/allowed_signers', text: 'key one\n'},
      );
      try {
        await copy(host);
      } finally {
        chmodSync(folder, 0o755);
      }
      function notices(): string[] {
        return sink.lines
          .filter(line => line.message.includes('allow-list file'))
          .map(line => `${line.level} ${line.message}`);
      }
      const unwritable = [notices(), existsSync(outside)];
      sink.lines.length = 0;
      mkdirSync(outside);
      writeFileSync(path.join(outside, 'allowed_signers'), 'edited\n');
      rmSync(path.join(remote, '.gitconfig'));
      await copy(host);
      deepStrictEqual(
        [unwritable, notices()],
        [
          [
            [
              `info the allow-list file was not copied: ${outside} is not writable`,
            ],
            false,
          ],
          [],
        ],
      );
    });

    it('F-1001 AC-24, AC-33, AC-36 (c181-copy-part): without ssh, with no allow-list file on the host, or with no gitconfig file copied, the allow-list is not copied and no .ssh is made', async () => {
      const noSsh = path.join(toolsFolder(), 'ssh');
      rmSync(noSsh);
      const signers = {path: '/host/home/.ssh/allowed_signers', text: 'k'};
      const mine = {main: read(RICH), xdgFile: {kind: 'absent' as const}};
      await copy(hostOf(mine, signers));
      const withoutSsh = existsSync(path.join(remote, '.ssh'));
      writeFileSync(noSsh, '#!/bin/sh\nexit 0\n');
      chmodSync(noSsh, 0o755);
      rmSync(path.join(remote, '.gitconfig'));
      await copy(hostOf(mine, undefined));
      const noFile = existsSync(path.join(remote, '.ssh'));
      writeFileSync(path.join(remote, '.gitconfig'), '# there\n');
      await copy(
        hostOf({main: read(RICH), xdgFile: {kind: 'absent'}}, signers),
      );
      deepStrictEqual(
        [withoutSsh, noFile, existsSync(path.join(remote, '.ssh'))],
        [false, false, false],
      );
    });

    it('F-1001 AC-41, 7.E5 (c181-copy-part): an allow-list target the remote user cannot create is skipped, and the rest is copied', async () => {
      const parent = path.join(folder, 'locked');
      mkdirSync(parent);
      chmodSync(parent, 0o555);
      try {
        await copy(
          hostOf(
            {main: read(RICH), xdgFile: {kind: 'absent'}},
            {path: '/host/locked/x/allowed_signers', text: 'k'},
          ),
        );
        deepStrictEqual(
          [
            textOf('.gitconfig')?.startsWith('[user]'),
            existsSync(path.join(remote, '.ssh')),
          ],
          [true, false],
        );
      } finally {
        chmodSync(parent, 0o755);
      }
    });

    it('F-1001 7.E4 (c181-copy-part): an allow-list file the host names and does not have, or a Windows host path on another drive, copies nothing of it and the rest goes on', async () => {
      const mine = {main: read(RICH), xdgFile: {kind: 'absent' as const}};
      const missing: HostGitConfig = {
        ...hostOf(mine, {path: '/host/home/.ssh/allowed_signers', text: 'k'}),
        readAllowList: () => Promise.resolve(undefined),
      };
      await copy(missing);
      const first = [
        textOf('.gitconfig')?.startsWith('[user]'),
        existsSync(path.join(remote, '.ssh')),
      ];
      rmSync(path.join(remote, '.gitconfig'));
      await copy({
        ...hostOf(mine, {path: 'D:\\keys\\allowed_signers', text: 'k'}),
        home: 'C:\\Users\\me',
        windows: true,
      });
      deepStrictEqual(
        [first, existsSync(path.join(remote, '.ssh'))],
        [[true, false], false],
      );
    });

    it('F-1001 BR-8 (c181-copy-part): a probe or a write that fails, or ends with a failing status, is logged at warn, and the connection may set the helper', async () => {
      const gone = {
        kind: 'fail' as const,
        failure: {kind: 'channelClosed' as const, detail: 'gone'},
      };
      /** A channel whose probe answers and whose next script ends as `ending`. */
      function probedThen(ending: ScriptEnding): RecordingChannel {
        return new RecordingChannel({
          identity: 'c1',
          platformHint: 'linux',
          scripts: [
            {
              interpreter: 'posixShell',
              matches: script => script.includes('home='),
              lines: ['home=/home/dev', 'git=1'],
              ending: {kind: 'exit', status: 0},
            },
            {
              interpreter: 'posixShell',
              matches: () => true,
              lines: [],
              ending,
            },
          ],
        });
      }
      const outcomes = [];
      for (const channel of [
        probedThen({kind: 'exit', status: 5}),
        probedThen(gone),
        endingChannel(gone),
      ]) {
        outcomes.push(
          await copyGitConfig({
            channel,
            host: hostOf({main: read('m'), xdgFile: {kind: 'absent'}}),
            containerXdgHome: undefined,
            logger: createLogger(sink, {minimumLevel: () => 'trace'}),
            cancellation: NEVER,
          }),
        );
      }
      deepStrictEqual(
        [
          outcomes,
          sink.lines
            .filter(line => line.level === 'warn')
            .map(line => line.message),
        ],
        [
          [{helperAllowed: true}, {helperAllowed: true}, {helperAllowed: true}],
          [
            'the Git configuration was not copied: exit 5',
            'the Git configuration was not copied: gone',
            "the container's Git configuration was not probed: gone",
          ],
        ],
      );
    });

    it('F-1001 BR-8 (c181-copy-part): a probe that cannot be read is logged at warn and the connection may set the helper', async () => {
      rmSync(path.join(toolsFolder(), 'getent'));
      setVariable('HOME', 'relative-home');
      const outcome = await copy(hostOf({main: read('m'), xdgFile: read('x')}));
      deepStrictEqual(
        [
          outcome,
          sink.lines.filter(line => line.level === 'warn').length,
          textOf('.gitconfig'),
        ],
        [{helperAllowed: true}, 1, undefined],
      );
    });
  });
});
