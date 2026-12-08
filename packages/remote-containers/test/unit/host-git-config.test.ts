import {deepStrictEqual} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {definedEntries} from '../../src/engine/engine-host.ts';
import {hostGitConfigOf} from '../../src/personalization/host-git-config.ts';

const NEVER = new AbortController().signal;

describe('the host side of the Git configuration copy (card containers-181, F-1001)', function () {
  this.timeout(30_000);
  let home = '';

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'host-git-config-'));
  });

  afterEach(() => {
    rmSync(home, {recursive: true, force: true});
  });

  /** The host's view, with Git's own variables set to this home and nothing of the user's real configuration. */
  function hostWith(changes: Record<string, string> = {}) {
    return hostGitConfigOf({
      home,
      windows: false,
      environment: {
        ...definedEntries(process.env),
        HOME: home,
        GIT_CONFIG_NOSYSTEM: '1',
        XDG_CONFIG_HOME: path.join(home, '.config'),
        ...changes,
      },
    });
  }

  /** A path as this platform spells it; Git says its paths with `/` on Windows. */
  function spelled(value: string | undefined): string | undefined {
    return value === undefined ? undefined : path.normalize(value);
  }

  const SIGNERS_SECTION =
    '[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n';

  it('F-1001 AC-22 (c181-copy-part): the allow-list key is read as Git’s global scope gives it, with ~ expanded', async () => {
    writeFileSync(path.join(home, '.gitconfig'), SIGNERS_SECTION);
    deepStrictEqual(
      spelled(await hostWith().allowedSignersFile(NEVER)),
      path.join(home, '.ssh', 'allowed_signers'),
    );
  });

  it('F-1001 AC-34 (c181-copy-part): a key only in the XDG file is seen when there is no main file, and not when there is one', async () => {
    mkdirSync(path.join(home, '.config', 'git'), {recursive: true});
    writeFileSync(path.join(home, '.config', 'git', 'config'), SIGNERS_SECTION);
    const alone = spelled(await hostWith().allowedSignersFile(NEVER));
    writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = A\n');
    const withMain = await hostWith().allowedSignersFile(NEVER);
    deepStrictEqual(
      [alone, withMain],
      [path.join(home, '.ssh', 'allowed_signers'), undefined],
    );
  });

  it('F-1001 AC-40 (c181-copy-part): GIT_CONFIG_GLOBAL decides the key, whatever the two files say', async () => {
    writeFileSync(
      path.join(home, '.gitconfig'),
      '[gpg "ssh"]\n\tallowedSignersFile = /main/signers\n',
    );
    writeFileSync(
      path.join(home, 'named'),
      '[gpg "ssh"]\n\tallowedSignersFile = /named/signers\n',
    );
    deepStrictEqual(
      await hostWith({
        GIT_CONFIG_GLOBAL: path.join(home, 'named'),
      }).allowedSignersFile(NEVER),
      '/named/signers',
    );
  });

  it('F-1001 AC-33 (c181-copy-part): no key, or a host without Git, gives none', async () => {
    writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = A\n');
    deepStrictEqual(
      [
        await hostWith().allowedSignersFile(NEVER),
        await hostWith({PATH: path.join(home, 'nowhere')}).allowedSignersFile(
          NEVER,
        ),
      ],
      [undefined, undefined],
    );
  });

  it('F-1001 AC-22, AC-33 (c181-copy-part): the allow-list file is read as bytes, and a file that is not there gives none', async () => {
    writeFileSync(path.join(home, 'signers'), 'key one\r\n');
    deepStrictEqual(
      [
        (await hostWith().readAllowList(path.join(home, 'signers')))?.toString(
          'latin1',
        ),
        await hostWith().readAllowList(path.join(home, 'missing')),
      ],
      ['key one\r\n', undefined],
    );
  });

  it('F-1001 BR-17 (c181-copy-part): the files are read from the XDG folder the environment names, and the host paths are the host’s', async () => {
    mkdirSync(path.join(home, 'x', 'git'), {recursive: true});
    writeFileSync(path.join(home, 'x', 'git', 'config'), 'named');
    const host = hostWith({XDG_CONFIG_HOME: path.join(home, 'x')});
    const sources = await host.sources();
    deepStrictEqual(
      [
        sources.main.kind,
        sources.xdgFile.kind === 'read'
          ? sources.xdgFile.bytes.toString()
          : sources.xdgFile.kind,
        host.home,
        host.windows,
      ],
      ['absent', 'named', home, false],
    );
  });
});
