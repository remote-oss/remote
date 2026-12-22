import {deepStrictEqual} from 'node:assert';
import {copyFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {packageExtensions} from './package-extensions.ts';
import {proofProblems} from './prerelease-proof.ts';
import {writeCodelessPack} from './prerelease-fixture.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** A stand-in publisher: uploads the VSIX it is given as it is, or exits 3 in the mode `fails`. */
const FAKE_PUBLISHER = `
import {readFileSync} from 'node:fs';
const [mode, , vsix, , registry] = process.argv.slice(2);
if (mode === 'fails') {
  process.stderr.write('stand-in publisher: refused\\n');
  process.exit(3);
}
await fetch(registry + '/api/-/publish', {
  method: 'POST',
  headers: {'content-type': 'application/octet-stream', authorization: 'Bearer ' + process.env.OVSX_PAT},
  body: readFileSync(vsix),
});
`;

/** The commit and the start of the proof's pre-release. */
const COMMIT = 'c'.repeat(40);
const START = new Date('2026-12-03T06:20:00Z');

describe('prerelease-proof (ADR-0017)', function () {
  this.timeout(60000);
  let workspace: TemporaryWorkspace;
  const RELEASE_VSIX = 'dist/vscode-remote-extensionpack-0.1.0.vsix';
  const PRERELEASE_VSIX =
    'dist/prerelease/vscode-remote-extensionpack-0.3.2026120306.vsix';

  /** The fake publisher's command in `mode`. */
  function publisher(mode: string): string[] {
    return [process.execPath, path.join(workspace.root, 'fake.mjs'), mode];
  }

  before(() => {
    workspace = new TemporaryWorkspace('prerelease-proof');
    workspace.write('fake.mjs', FAKE_PUBLISHER);
    writeCodelessPack(workspace);
    packageExtensions(workspace.root, ['remote-extensionpack']);
  });

  after(() => {
    workspace.remove();
  });

  it('passes: the pre-release carries its version and the property, the release VSIX passes the release check, and the pre-release is uploaded as it is', async () => {
    deepStrictEqual(
      await proofProblems(
        workspace.root,
        'remote-extensionpack',
        COMMIT,
        START,
        publisher('asIs'),
      ),
      [],
    );
  });

  it("names a publisher that fails, a release VSIX the release check refuses, and a release VSIX that isn't there", async () => {
    const failed = await proofProblems(
      workspace.root,
      'remote-extensionpack',
      COMMIT,
      START,
      publisher('fails'),
    );
    copyFileSync(
      path.join(workspace.root, PRERELEASE_VSIX),
      path.join(workspace.root, RELEASE_VSIX),
    );
    const refused = await proofProblems(
      workspace.root,
      'remote-extensionpack',
      COMMIT,
      START,
      publisher('asIs'),
    );
    rmSync(path.join(workspace.root, RELEASE_VSIX));
    const missing = await proofProblems(
      workspace.root,
      'remote-extensionpack',
      COMMIT,
      START,
      publisher('asIs'),
    );
    deepStrictEqual(
      [failed, refused, missing.map(problem => problem.includes('ENOENT'))],
      [
        ['the publisher exited with 3: stand-in publisher: refused'],
        [
          `${path.normalize(RELEASE_VSIX)}: the manifest carries Microsoft.VisualStudio.Code.PreRelease: a pre-release, which prerelease.yml publishes`,
          `${path.normalize(RELEASE_VSIX)}: the manifest's version 0.3.2026120306 has an odd minor above 0.1, which only pre-releases take`,
        ],
        [true],
      ],
    );
  });

  it('names a packing that fails, before anything is uploaded', async () => {
    const unpacked = await proofProblems(
      workspace.root,
      'remote-extensionpack',
      COMMIT,
      START,
      publisher('asIs'),
      (vsceArguments, folder) => {
        throw new Error(
          `vsce ${vsceArguments.join(' ')} in ${path.basename(folder)} is not run`,
        );
      },
    );
    deepStrictEqual(unpacked, [
      'vsce ls --no-dependencies in remote-extensionpack is not run',
    ]);
  });
});
