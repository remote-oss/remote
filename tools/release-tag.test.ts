import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {releaseOf, writeRelease} from './release-tag.ts';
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

  beforeEach(() => {
    workspace = new TemporaryWorkspace('release-tag');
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

  it('takes a pre-release version as the manifest and the CHANGELOG hold it', () => {
    writeShipped('remote-ssh', '0.1.0-rc.1', 'Remote - SSH');
    workspace.write(
      'packages/remote-ssh/CHANGELOG.md',
      '## 0.1.0-rc.1\n\nA candidate.\n',
    );
    deepStrictEqual(releaseOf(workspace.root, 'remote-ssh-v0.1.0-rc.1'), {
      folder: 'remote-ssh',
      vsix: 'dist/remote-ssh-0.1.0-rc.1.vsix',
      title: 'Remote - SSH 0.1.0-rc.1',
      notes: 'A candidate.',
    });
  });

  it('refuses a tag of no release shape, of no folder, of a package the release does not ship, and of another version', () => {
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'suite-scope-v1'),
        releaseOf(workspace.root, 'remote-ssh-0.1.0'),
        releaseOf(workspace.root, 'vscode-remote-extensionpack-v0.1.0'),
        releaseOf(workspace.root, 'packages/remote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'remote-other-v0.1.0'),
        releaseOf(workspace.root, 'remote-ssh-v0.2.0'),
      ],
      [
        'suite-scope-v1 is no release tag: a tag is <folder>-v<version>',
        'remote-ssh-0.1.0 is no release tag: a tag is <folder>-v<version>',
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
});
