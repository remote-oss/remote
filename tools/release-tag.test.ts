import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  mainProblem,
  releaseBranchOf,
  releaseOf,
  writeRelease,
} from './release-tag.ts';
import {packageFolders, REPOSITORY_ROOT} from './repository.ts';
import {SHIPPED_EXTENSION_IDS} from './vsix-rules.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('release-tag (card #3365)', () => {
  let workspace: TemporaryWorkspace;

  /** Writes a shipped package's manifest at `version`, named `displayName`. */
  function writeShipped(
    folder: string,
    version: string,
    displayName: string,
  ): void {
    workspace.writeManifest(folder, {
      publisher: 'remote-oss',
      version,
      displayName,
    });
  }

  /** Runs git in the workspace, a scratch repository with its own identity and no global or system configuration. */
  function runGit(...gitArguments: string[]): void {
    spawnSync(
      'git',
      [
        '-c',
        'user.name=release-tag',
        '-c',
        'user.email=release-tag@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...gitArguments,
      ],
      {
        cwd: workspace.root,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      },
    );
  }

  /** Makes the workspace a repository whose one commit holds its files and is main as a tag's run fetches it. */
  function commitOnMain(): void {
    runGit('init', '-q', '-b', 'main');
    runGit('add', '-A');
    runGit('commit', '-q', '-m', 'one');
    runGit('update-ref', 'refs/remotes/origin/main', 'HEAD');
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('release-tag');
    workspace.write('tools/release-packages.json', [
      'remote-containers',
      'remote-explorer',
      'remote-extensionpack',
      'remote-other',
      'remote-ssh',
      'remote-ssh-edit',
    ]);
    writeShipped('remote-ssh', '0.1.0', 'Remote - SSH');
    workspace.write(
      'packages/remote-ssh/CHANGELOG.md',
      "# Changelog\n\n## 0.1.0\n\n### What's in this release\n\nSSH hosts.\n\n## 0.0.9\n\nEarlier.\n",
    );
    workspace.writeManifest('remote-extensionpack', {
      name: 'vscode-remote-extensionpack',
      publisher: 'remote-oss',
      version: '0.1.0',
      displayName: '%displayName%',
    });
    workspace.write('packages/remote-extensionpack/package.nls.json', {
      displayName: 'Remote Development',
    });
    workspace.write(
      'docs/remote-extensionpack/CHANGELOG.md',
      '# Changelog\n\n## 0.1.0\n\nThe pack.\n',
    );
    workspace.writeManifest('remote-other', {
      publisher: 'remote-oss',
      version: '0.1.0',
    });
  });

  afterEach(() => {
    workspace.remove();
  });

  it("gives a shipped package's folder, VSIX, title and notes by its folder, from its own CHANGELOG or docs/<folder>'s", () => {
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'remote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'remote-extensionpack-v0.1.0'),
      ],
      [
        {
          folder: 'remote-ssh',
          vsix: 'dist/remote-ssh-0.1.0.vsix',
          title: 'Remote - SSH 0.1.0',
          notes: "### What's in this release\n\nSSH hosts.",
        },
        {
          folder: 'remote-extensionpack',
          vsix: 'dist/vscode-remote-extensionpack-0.1.0.vsix',
          title: 'Remote Development 0.1.0',
          notes: 'The pack.',
        },
      ],
    );
  });

  it("takes the package's own CHANGELOG over docs/<folder>'s when both exist", () => {
    workspace.write(
      'docs/remote-ssh/CHANGELOG.md',
      '## 0.1.0\n\nThe docs copy.\n',
    );
    deepStrictEqual(
      (releaseOf(workspace.root, 'remote-ssh-v0.1.0') as {notes: string}).notes,
      "### What's in this release\n\nSSH hosts.",
    );
  });

  it('refuses a package that tools/release-packages.json does not list, shipped or not: Remote - WSL and the server at 0.0.0', () => {
    writeShipped('remote-wsl', '0.0.0', 'WSL');
    workspace.write('packages/remote-wsl/CHANGELOG.md', '## 0.0.0\n\nWSL.\n');
    workspace.writeManifest('remote-server', {version: '0.0.0'});
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'remote-wsl-v0.0.0'),
        releaseOf(workspace.root, 'remote-server-v0.0.0'),
      ],
      [
        "remote-wsl-v0.0.0 names packages/remote-wsl, which tools/release-packages.json doesn't list as releasable",
        "remote-server-v0.0.0 names packages/remote-server, which tools/release-packages.json doesn't list as releasable",
      ],
    );
  });

  it("the repository's releasable packages are folders of shipped extensions", () => {
    const releasable = JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, 'tools', 'release-packages.json'),
        'utf8',
      ),
    ) as string[];
    deepStrictEqual(
      releasable.filter(folder => {
        if (!packageFolders(REPOSITORY_ROOT).includes(folder)) {
          return true;
        }
        const manifest = JSON.parse(
          readFileSync(
            path.join(REPOSITORY_ROOT, 'packages', folder, 'package.json'),
            'utf8',
          ),
        ) as {publisher?: string; name?: string};
        return !SHIPPED_EXTENSION_IDS.includes(
          `${String(manifest.publisher)}.${String(manifest.name)}`,
        );
      }),
      [],
    );
  });

  it('ADR-0017: refuses a tag with a pre-release suffix, which no gallery takes, even where the manifest and the CHANGELOG hold it', () => {
    writeShipped('remote-ssh', '0.1.0-rc.1', 'Remote - SSH');
    workspace.write(
      'packages/remote-ssh/CHANGELOG.md',
      '## 0.1.0-rc.1\n\nA candidate.\n',
    );
    deepStrictEqual(
      releaseOf(workspace.root, 'remote-ssh-v0.1.0-rc.1'),
      'remote-ssh-v0.1.0-rc.1 is no release tag: a tag is <folder>-v<version>',
    );
  });

  it("ADR-0017: refuses a tag while its package's CHANGELOG still has a ## Next release section, above or below the version's", () => {
    const sections = "## 0.1.0\n\n### What's in this release\n\nSSH hosts.\n";
    workspace.write(
      'packages/remote-ssh/CHANGELOG.md',
      `# Changelog\n\n## Next release\n\nA fix.\n\n${sections}`,
    );
    workspace.write(
      'docs/remote-extensionpack/CHANGELOG.md',
      '# Changelog\n\n## 0.1.0\n\nThe pack.\n\n## Next release  \n',
    );
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'remote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'remote-extensionpack-v0.1.0'),
      ],
      [
        'remote-ssh-v0.1.0: packages/remote-ssh/CHANGELOG.md still has a ## Next release section; the release names it ## 0.1.0',
        'remote-extensionpack-v0.1.0: docs/remote-extensionpack/CHANGELOG.md still has a ## Next release section; the release names it ## 0.1.0',
      ],
    );
  });

  it('refuses a tag of no release shape, of no folder, of a package the release does not ship, and of another version', () => {
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'suite-scope-v1'),
        releaseOf(workspace.root, 'remote-ssh-0.1.0'),
        releaseOf(workspace.root, 'x\nremote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'vscode-remote-extensionpack-v0.1.0'),
        releaseOf(workspace.root, 'packages/remote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'remote-other-v0.1.0'),
        releaseOf(workspace.root, 'remote-ssh-v0.2.0'),
      ],
      [
        'suite-scope-v1 is no release tag: a tag is <folder>-v<version>',
        'remote-ssh-0.1.0 is no release tag: a tag is <folder>-v<version>',
        'x\nremote-ssh-v0.1.0 is no release tag: a tag is <folder>-v<version>',
        'vscode-remote-extensionpack-v0.1.0 names no package: there is no folder packages/vscode-remote-extensionpack',
        'packages/remote-ssh-v0.1.0 names no package: there is no folder packages/packages/remote-ssh',
        "remote-other-v0.1.0 names packages/remote-other, which the release doesn't ship",
        'remote-ssh-v0.2.0 names version 0.2.0, but packages/remote-ssh is at 0.1.0',
      ],
    );
  });

  it('refuses a tag whose package has no CHANGELOG, or no text under its version in it', () => {
    writeShipped('remote-explorer', '0.1.0', 'Remote Explorer');
    writeShipped('remote-ssh-edit', '0.1.0', 'Remote - SSH: Editing');
    workspace.write(
      'packages/remote-ssh-edit/CHANGELOG.md',
      '## 0.0.1\n\nOld.\n',
    );
    writeShipped('remote-containers', '0.1.0', 'Dev Containers');
    workspace.write(
      'packages/remote-containers/CHANGELOG.md',
      '## 0.1.0\n\n## 0.0.1\n\nOld.\n',
    );
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'remote-explorer-v0.1.0'),
        releaseOf(workspace.root, 'remote-ssh-edit-v0.1.0'),
        releaseOf(workspace.root, 'remote-containers-v0.1.0'),
      ],
      [
        'remote-explorer-v0.1.0: neither packages/remote-explorer nor docs/remote-explorer has a CHANGELOG.md',
        'remote-ssh-edit-v0.1.0: packages/remote-ssh-edit/CHANGELOG.md has no text under ## 0.1.0',
        'remote-containers-v0.1.0: packages/remote-containers/CHANGELOG.md has no text under ## 0.1.0',
      ],
    );
  });

  it("writes a release's notes and title beside its VSIX and gives the step's outputs, and writes nothing for a refused tag", () => {
    const notesFile = path.join(workspace.root, 'dist', 'release-notes.md');
    commitOnMain();
    const refused = writeRelease(workspace.root, 'remote-ssh-v0.2.0');
    const refusedWrote = existsSync(notesFile);
    deepStrictEqual(
      [
        refused,
        refusedWrote,
        writeRelease(workspace.root, 'remote-ssh-v0.1.0'),
        readFileSync(notesFile, 'utf8'),
        readFileSync(
          path.join(workspace.root, 'dist', 'release-title.txt'),
          'utf8',
        ),
      ],
      [
        'remote-ssh-v0.2.0 names version 0.2.0, but packages/remote-ssh is at 0.1.0',
        false,
        [
          'folder=remote-ssh',
          'vsix=dist/remote-ssh-0.1.0.vsix',
          'notes=dist/release-notes.md',
          'title=dist/release-title.txt',
        ],
        "### What's in this release\n\nSSH hosts.\n",
        'Remote - SSH 0.1.0',
      ],
    );
  });

  it('#3365: refuses a commit that is not on main, and one whose ancestry git cannot tell, before it writes anything', () => {
    runGit('init', '-q', '-b', 'main');
    runGit('add', '-A');
    runGit('commit', '-q', '-m', 'one');
    const unknown = String(mainProblem(workspace.root, 'remote-ssh-v0.1.0'));
    runGit('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const onMain = mainProblem(workspace.root, 'remote-ssh-v0.1.0');
    runGit(
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'two, on a branch of its own',
    );
    deepStrictEqual(
      [
        unknown.startsWith(
          "remote-ssh-v0.1.0: git can't tell whether its commit is on main: ",
        ),
        onMain,
        writeRelease(workspace.root, 'remote-ssh-v0.1.0'),
        existsSync(path.join(workspace.root, 'dist')),
      ],
      [
        true,
        undefined,
        'remote-ssh-v0.1.0: its commit is on neither main (refs/remotes/origin/main) nor its release branch (refs/remotes/origin/release/remote-ssh-0.1.0)',
        false,
      ],
    );
  });

  it("#3459: names a tag's release branch release/<folder>-<version>, and none for a name of no release shape", () => {
    deepStrictEqual(
      [
        'remote-ssh-v0.1.0',
        'remote-ssh-edit-v0.1.1',
        'remote-explorer-v0.2.0-rc.1',
        'remote-ssh',
        'v0.1.0',
      ].map(releaseBranchOf),
      [
        'release/remote-ssh-0.1.0',
        'release/remote-ssh-edit-0.1.1',
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it("#3459: takes a commit on the tag's own release branch, and refuses one on another version's or package's branch only", () => {
    commitOnMain();
    runGit('commit', '-q', '--allow-empty', '-m', 'two, on release branches');
    for (const branch of [
      'release/remote-ssh-0.1.0',
      'release/remote-ssh-0.2.0',
      'release/remote-ssh-edit-0.1.0',
    ]) {
      runGit('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
    }
    deepStrictEqual(
      [
        mainProblem(workspace.root, 'remote-ssh-v0.1.0'),
        mainProblem(workspace.root, 'remote-ssh-v0.2.0'),
        mainProblem(workspace.root, 'remote-ssh-edit-v0.1.0'),
        mainProblem(workspace.root, 'remote-ssh-v0.3.0'),
        mainProblem(workspace.root, 'remote-explorer-v0.1.0'),
        mainProblem(workspace.root, 'no-release-shape'),
      ],
      [
        undefined,
        undefined,
        undefined,
        'remote-ssh-v0.3.0: its commit is on neither main (refs/remotes/origin/main) nor its release branch (refs/remotes/origin/release/remote-ssh-0.3.0)',
        'remote-explorer-v0.1.0: its commit is on neither main (refs/remotes/origin/main) nor its release branch (refs/remotes/origin/release/remote-explorer-0.1.0)',
        'no-release-shape: its commit is not on main (refs/remotes/origin/main)',
      ],
    );
  });

  it('#3459: prints the release branch for the run to fetch, and fails for a name of no release shape', () => {
    function runTool(...toolArguments: string[]) {
      return spawnSync(
        process.execPath,
        [path.join(REPOSITORY_ROOT, 'tools/release-tag.ts'), ...toolArguments],
        {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
      );
    }
    const named = runTool('--release-branch', 'remote-ssh-edit-v0.1.1');
    const refused = runTool('--release-branch', 'remote-ssh');
    deepStrictEqual(
      [named.status, named.stdout, refused.status, refused.stderr],
      [
        0,
        'release/remote-ssh-edit-0.1.1\n',
        1,
        'release-tag: remote-ssh is no release tag\n',
      ],
    );
  });
});
