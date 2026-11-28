import {deepStrictEqual} from 'node:assert';
import {releaseOf} from './release-tag.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('release-tag (card #3365)', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('release-tag');
    workspace.writeManifest('remote-ssh', {
      publisher: 'remote-oss',
      version: '0.1.0',
    });
    workspace.writeManifest('remote-extensionpack', {
      name: 'vscode-remote-extensionpack',
      publisher: 'remote-oss',
      version: '0.1.0',
    });
    workspace.writeManifest('remote-other', {
      publisher: 'remote-oss',
      version: '0.1.0',
    });
  });

  afterEach(() => {
    workspace.remove();
  });

  it('gives the folder and the VSIX of a shipped package whose version the tag names, by its folder', () => {
    deepStrictEqual(
      [
        releaseOf(workspace.root, 'remote-ssh-v0.1.0'),
        releaseOf(workspace.root, 'remote-extensionpack-v0.1.0'),
      ],
      [
        {folder: 'remote-ssh', vsix: 'dist/remote-ssh-0.1.0.vsix'},
        {
          folder: 'remote-extensionpack',
          vsix: 'dist/vscode-remote-extensionpack-0.1.0.vsix',
        },
      ],
    );
  });

  it('takes a pre-release version as the manifest holds it', () => {
    workspace.writeManifest('remote-ssh', {
      publisher: 'remote-oss',
      version: '0.1.0-rc.1',
    });
    deepStrictEqual(releaseOf(workspace.root, 'remote-ssh-v0.1.0-rc.1'), {
      folder: 'remote-ssh',
      vsix: 'dist/remote-ssh-0.1.0-rc.1.vsix',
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
});
