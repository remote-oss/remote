import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {refreshCliBin} from '../../../packages/remote-containers/src/cli-bin/cli-bin.ts';
import {nodeCliBinFs} from '../../../packages/remote-containers/src/cli-bin/node-cli-bin-fs.ts';

const PACKAGE = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'packages',
  'remote-containers',
);

/** A drive path as Git Bash spells it: `C:\a\b` is `/c/a/b`. */
function bashForm(windowsPath: string): string {
  return `/${windowsPath[0]?.toLowerCase() ?? ''}${windowsPath.slice(2).replaceAll('\\', '/')}`;
}

describe('the devcontainer launcher from Git Bash on Windows (card #4852)', function () {
  this.timeout(300_000);
  let root = '';
  let cliBin = '';
  // windows-form: this suite runs on Windows only, and Git for Windows installs under the Program Files folder
  const bash = path.join(
    process.env.ProgramFiles ?? 'C:\\Program Files',
    'Git',
    'bin',
    'bash.exe',
  );

  before(async function () {
    if (
      process.platform !== 'win32' ||
      !existsSync(path.join(PACKAGE, 'dist', 'cli-launcher.js'))
    ) {
      this.skip();
    }
    root = mkdtempSync(path.join(tmpdir(), 'c4852-'));
    await refreshCliBin(
      root,
      {
        extensionPath: PACKAGE,
        appRoot: '/nowhere',
        editorPath: process.execPath,
        quality: 'stable',
      },
      nodeCliBinFs,
    );
    cliBin = path.join(realpathSync.native(root), 'cli-bin');
  });

  after(() => {
    rmSync(root, {recursive: true, force: true});
  });

  /** Runs `script` in a Git Bash login shell that inherits the Windows PATH with cli-bin first, as "Add" leaves it. */
  function run(script: string): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    return spawnSync(bash, ['-l', '-c', script], {
      encoding: 'utf8',
      env: {...process.env, PATH: `${cliBin};${process.env.PATH ?? ''}`},
    });
  }

  it('F-1201 AC-68 (c4852-git-bash): from a Git Bash login shell, devcontainer is the extensionless launcher in cli-bin, and --version and --help print the bundled CLI’s version and usage with exit 0', () => {
    const which = run('command -v devcontainer');
    const version = run('devcontainer --version');
    const help = run('devcontainer --help');
    const bundled = (
      JSON.parse(
        readFileSync(
          path.join(
            PACKAGE,
            'node_modules',
            '@devcontainers',
            'cli',
            'package.json',
          ),
          'utf8',
        ),
      ) as {version: string}
    ).version;
    deepStrictEqual(
      [
        which.status,
        which.stdout.trim(),
        version.status,
        version.stdout.trim(),
        version.stderr,
        help.status,
        help.stdout.includes('Commands:'),
        help.stderr,
      ],
      [
        0,
        bashForm(path.join(cliBin, 'devcontainer')),
        0,
        bundled,
        '',
        0,
        true,
        '',
      ],
    );
  });
});
