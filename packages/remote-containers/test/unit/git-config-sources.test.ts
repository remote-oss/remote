import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  readGitConfigSources,
  sourcePathsOf,
} from '../../src/personalization/git-config-sources.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

describe('the host files the Git configuration copy reads (card containers-181, F-1001)', () => {
  let home = '';

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'git-sources-'));
  });

  afterEach(() => {
    shell('chmod -R u+rwx .');
    rmSync(home, {recursive: true, force: true});
  });

  /** Runs `script` in a shell in the home folder, as the rows make links and take modes away. */
  function shell(script: string): void {
    spawnSync('sh', ['-c', script], {cwd: home});
  }

  /** What was read, as small values: the kind, the bytes as text and the file named. */
  function shown(read: Awaited<ReturnType<typeof readGitConfigSources>>) {
    return [read.main, read.xdgFile].map(source =>
      source.kind === 'read'
        ? [source.kind, source.bytes.toString('latin1'), source.file]
        : source.kind === 'unreadable'
          ? [source.kind, source.file]
          : [source.kind],
    );
  }

  it('F-1001 BR-17 (c181-copy-part): the sources are the home folder’s .gitconfig and the XDG file, by default under .config and else under XDG_CONFIG_HOME', () => {
    deepStrictEqual(
      [
        sourcePathsOf({home: '/h', xdgConfigHome: undefined}),
        sourcePathsOf({home: '/h', xdgConfigHome: ''}),
        sourcePathsOf({home: '/h', xdgConfigHome: '/x'}),
      ],
      [
        {
          main: path.join('/h', '.gitconfig'),
          xdgFile: path.join('/h', '.config', 'git', 'config'),
        },
        {
          main: path.join('/h', '.gitconfig'),
          xdgFile: path.join('/h', '.config', 'git', 'config'),
        },
        {
          main: path.join('/h', '.gitconfig'),
          xdgFile: path.join('/x', 'git', 'config'),
        },
      ],
    );
  });

  it('F-1001 AC-13, AC-26 (c181-copy-part): both files are read as bytes, CRLF kept, from the XDG folder the window names and not the default one', async () => {
    mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
    mkdirSync(path.join(home, 'xdgFile', 'git'), {recursive: true});
    writeFileSync(path.join(home, '.gitconfig'), '[user]\r\n\tname = A\r\n');
    writeFileSync(path.join(home, '.config', 'git', 'config'), 'default\n');
    writeFileSync(path.join(home, 'xdgFile', 'git', 'config'), 'named\r\n');
    deepStrictEqual(
      [
        shown(await readGitConfigSources({home, xdgConfigHome: undefined})),
        shown(
          await readGitConfigSources({
            home,
            xdgConfigHome: path.join(home, 'xdgFile'),
          }),
        ),
      ],
      [
        [
          ['read', '[user]\r\n\tname = A\r\n', path.join(home, '.gitconfig')],
          ['read', 'default\n', path.join(home, '.config', 'git', 'config')],
        ],
        [
          ['read', '[user]\r\n\tname = A\r\n', path.join(home, '.gitconfig')],
          ['read', 'named\r\n', path.join(home, 'xdgFile', 'git', 'config')],
        ],
      ],
    );
  });

  it('F-1001 AC-9, AC-13 (c181-copy-part): files that are not there are absent, whichever is missing', async () => {
    mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
    writeFileSync(path.join(home, '.config', 'git', 'config'), 'x');
    deepStrictEqual(
      [
        shown(
          await readGitConfigSources({
            home: path.join(home, 'nobody'),
            xdgConfigHome: undefined,
          }),
        ),
        shown(await readGitConfigSources({home, xdgConfigHome: undefined})).map(
          source => source[0],
        ),
      ],
      [
        [['absent'], ['absent']],
        ['absent', 'read'],
      ],
    );
  });

  describeHostScriptRuns('with links and modes, made by a shell', () => {
    it('F-1001 AC-37 (c181-copy-part): a link is followed and its target’s bytes read, with the link’s own path named; a dangling link is absent', async () => {
      writeFileSync(path.join(home, 'real'), '[user]\n\tname = A\n');
      shell('ln -s real .gitconfig');
      const followed = shown(
        await readGitConfigSources({home, xdgConfigHome: undefined}),
      );
      rmSync(path.join(home, 'real'));
      const dangling = shown(
        await readGitConfigSources({home, xdgConfigHome: undefined}),
      );
      deepStrictEqual(
        [followed[0], dangling[0]],
        [
          ['read', '[user]\n\tname = A\n', path.join(home, '.gitconfig')],
          ['absent'],
        ],
      );
    });

    it('F-1001 7.E1 (c181-copy-part): an unreadable main file, or a link to one, is unreadable with its own path, and the XDG file is then not read', async () => {
      mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
      writeFileSync(path.join(home, '.config', 'git', 'config'), 'x');
      writeFileSync(path.join(home, 'real'), 'y');
      shell('chmod 000 real');
      const direct = path.join(home, '.gitconfig');
      writeFileSync(direct, 'z');
      shell('chmod 000 .gitconfig');
      const byFile = shown(
        await readGitConfigSources({home, xdgConfigHome: undefined}),
      );
      rmSync(direct, {force: true});
      shell('ln -s real .gitconfig');
      const byLink = shown(
        await readGitConfigSources({home, xdgConfigHome: undefined}),
      );
      shell('chmod 644 real');
      deepStrictEqual(
        [byFile, byLink],
        [
          [['unreadable', direct], ['absent']],
          [['unreadable', direct], ['absent']],
        ],
      );
    });

    it('F-1001 7.E3 (c181-copy-part): a folder on the way that cannot be searched makes the file unreadable, and a file where a folder should be makes it absent', async () => {
      mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
      writeFileSync(path.join(home, '.config', 'git', 'config'), 'x');
      shell('chmod 000 .config/git');
      const blocked = shown(
        await readGitConfigSources({home, xdgConfigHome: undefined}),
      );
      shell('chmod 755 .config/git');
      const named = path.join(home, 'plain');
      writeFileSync(named, 'not a folder');
      const inFile = shown(
        await readGitConfigSources({home, xdgConfigHome: named}),
      );
      deepStrictEqual([blocked[1]?.[0], inFile[1]], ['unreadable', ['absent']]);
    });

    it('F-1001 7.E3 (c181-copy-part): a readable main file with an unreadable XDG file gives the main file and an unreadable XDG', async () => {
      mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
      const xdgFile = path.join(home, '.config', 'git', 'config');
      writeFileSync(xdgFile, 'x');
      shell('chmod 000 .config/git/config');
      writeFileSync(path.join(home, '.gitconfig'), 'm');
      deepStrictEqual(
        shown(await readGitConfigSources({home, xdgConfigHome: undefined})),
        [
          ['read', 'm', path.join(home, '.gitconfig')],
          ['unreadable', xdgFile],
        ],
      );
    });
  });
});
