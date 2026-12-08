/**
 * @fileoverview A pack with no code, for the rows that pack a pre-release with the real vsce (ADR-0017): its manifest,
 * licence, readme, CHANGELOG with a `## Next release` section and ignore file, so `vsce package` has all it needs and
 * nothing to build.
 */

import {EDITOR_ENGINE} from './editor-floor.ts';
import type {TemporaryWorkspace} from './temporary-workspace.ts';

/** Writes packages/remote-extensionpack of a pack with no code into `workspace`, at version 0.1.0. */
export function writeCodelessPack(workspace: TemporaryWorkspace): void {
  workspace.writeManifest('remote-extensionpack', {
    name: 'vscode-remote-extensionpack',
    displayName: 'Remote Development',
    description: 'The remote extensions.',
    publisher: 'remote-oss',
    version: '0.1.0',
    license: 'MIT',
    engines: {vscode: EDITOR_ENGINE},
    extensionPack: ['remote-oss.remote-ssh'],
    repository: {
      type: 'git',
      url: 'https://github.com/remote-oss/remote.git',
      directory: 'packages/remote-extensionpack',
    },
  });
  workspace.write('packages/remote-extensionpack/LICENSE', 'MIT License\n');
  workspace.write(
    'packages/remote-extensionpack/README.md',
    '# Remote Development\n',
  );
  workspace.write(
    'packages/remote-extensionpack/CHANGELOG.md',
    '# Changelog\n\n## Next release\n\n- a change\n',
  );
  workspace.write(
    'packages/remote-extensionpack/.vscodeignore',
    '**\n!package.json\n!LICENSE\n!README.md\n',
  );
}
