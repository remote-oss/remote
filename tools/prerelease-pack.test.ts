import {deepStrictEqual, strictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {copyFileSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {packageExtensions} from './package-extensions.ts';
import {packPlanned, prereleaseChangelog, runPack} from './prerelease-pack.ts';
import {writeCodelessPack} from './prerelease-fixture.ts';
import {sha256Of, vsixChannelFacts} from './prerelease-vsix.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** The pinned commit of the tests' runs, and an earlier one. */
const COMMIT = 'c'.repeat(40);
const EARLIER = 'e'.repeat(40);

/** The message `work` throws, or `no error`. */
function thrownOf(work: () => unknown): string {
  try {
    work();
    return 'no error';
  } catch (error) {
    return (error as Error).message;
  }
}

describe('prerelease-pack (ADR-0017)', () => {
  describe('the CHANGELOG', () => {
    const RELEASED =
      "# Changelog\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n";

    it('names the ## Next release section after the pre-release and its commit', () => {
      strictEqual(
        prereleaseChangelog(
          `# Changelog\n\n## Next release\n\nA fix.\n\n${RELEASED.slice(13)}`,
          '0.3.2026120306',
          COMMIT,
        ),
        `# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\nA fix.\n\n${RELEASED.slice(13)}`,
      );
    });

    it('right after a release, puts the heading above the release with "No changes since" at the release commit only', () => {
      deepStrictEqual(
        [
          prereleaseChangelog(RELEASED, '0.3.2026120306', COMMIT, {
            version: '0.2.0',
            commit: COMMIT,
          }),
          prereleaseChangelog(RELEASED, '0.3.2026120306', COMMIT, {
            version: '0.2.0',
            commit: EARLIER,
          }),
          prereleaseChangelog('# Changelog\n', '0.3.2026120306', COMMIT),
        ],
        [
          "# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\nNo changes since 0.2.0.\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n",
          "# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n\n## 0.2.0\n\n### What's in this release\n\nHosts.\n",
          '# Changelog\n\n## 0.3.2026120306 (pre-release, from ccccccc)\n',
        ],
      );
    });
  });

  describe('the pack', () => {
    let workspace: TemporaryWorkspace;

    beforeEach(() => {
      workspace = new TemporaryWorkspace('prerelease-pack');
    });

    afterEach(() => {
      workspace.remove();
    });

    /** Packs with `environment`, and gives the exit code, outputs and notes. */
    function invoke(
      environment: Record<string, string>,
    ): [number, string[], string[]] {
      const outputs: string[] = [];
      const notes: string[] = [];
      const code = runPack(
        workspace.root,
        {PRERELEASE_SHA: COMMIT, ...environment},
        {
          output: line => outputs.push(line),
          note: line => notes.push(line),
        },
      );
      return [code, outputs, notes];
    }

    it('with nothing planned packs nothing and prints empty hashes', () => {
      const [code, outputs] = invoke({});
      deepStrictEqual([code, outputs], [0, ['hashes={}']]);
    });

    it('refuses a pinned commit that is no full sha, and passes an error on as exit 1', () => {
      deepStrictEqual(
        [
          invoke({PRERELEASE_SHA: 'main'}),
          invoke({
            PRERELEASE_PACKAGES:
              '[{"folder":"remote-x","name":"x","version":"0.3.2026120306"}]',
          }),
        ].map(([code, , notes]) => [code, notes]),
        [
          [1, ['PRERELEASE_SHA is main, not a full commit sha']],
          [1, ['no package folder packages/remote-x']],
        ],
      );
    });

    it('runs from the command line: the hashes on stdout', () => {
      const runner = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) =>
            !name.startsWith('PRERELEASE_') && name !== 'GITHUB_STEP_SUMMARY',
        ),
      );
      const packed = spawnSync(
        process.execPath,
        [path.join(REPOSITORY_ROOT, 'tools/prerelease-pack.ts')],
        {
          encoding: 'utf8',
          env: {...runner, PRERELEASE_SHA: COMMIT, PRERELEASE_PACKAGES: '[]'},
        },
      );
      deepStrictEqual([packed.status, packed.stdout], [0, 'hashes={}\n']);
    });

    it('pack packs a planned pack with the real vsce into a VSIX with the property and the version, gives its sha256, and leaves the manifest and CHANGELOG as they were', function () {
      this.timeout(60000);
      writeCodelessPack(workspace);
      const outputs: string[] = [];
      const notes: string[] = [];
      const code = runPack(
        workspace.root,
        {
          PRERELEASE_SHA: COMMIT,
          PRERELEASE_PACKAGES: JSON.stringify([
            {
              folder: 'remote-extensionpack',
              name: 'vscode-remote-extensionpack',
              version: '0.3.2026120306',
            },
          ]),
        },
        {output: line => outputs.push(line), note: line => notes.push(line)},
      );
      const vsix = path.join(
        workspace.root,
        'dist/prerelease/vscode-remote-extensionpack-0.3.2026120306.vsix',
      );
      const hash = sha256Of(readFileSync(vsix));
      deepStrictEqual(
        [
          code,
          vsixChannelFacts(vsix),
          outputs,
          notes,
          ['package.json', 'CHANGELOG.md'].map(file =>
            readFileSync(
              path.join(workspace.root, 'packages/remote-extensionpack', file),
              'utf8',
            ),
          ),
        ],
        [
          0,
          {version: '0.3.2026120306', preRelease: 'true'},
          [`hashes=${JSON.stringify({'remote-extensionpack': hash})}`],
          [`remote-extensionpack: sha256 ${hash}`],
          [
            readFileSync(
              path.join(
                workspace.root,
                'packages/remote-extensionpack/package.json',
              ),
              'utf8',
            ),
            '# Changelog\n\n## Next release\n\n- a change\n',
          ],
        ],
      );
    });

    it('refuses a packed VSIX whose manifest lacks the property or has another version, naming its package', function () {
      this.timeout(60000);
      writeCodelessPack(workspace);
      packageExtensions(workspace.root, ['remote-extensionpack']);
      const releaseVsix = path.join(
        workspace.root,
        'dist/vscode-remote-extensionpack-0.1.0.vsix',
      );
      /** A vsce that lists the pack's files and packs the release VSIX, as a vsce without `--pre-release` would. */
      function releasePacker(vsceArguments: string[]): string {
        if (vsceArguments[0] === 'package') {
          copyFileSync(releaseVsix, String(vsceArguments.at(-1)));
        }
        return 'package.json\nLICENSE\nREADME.md\n';
      }
      strictEqual(
        thrownOf(() =>
          packPlanned(
            workspace.root,
            COMMIT,
            [
              {
                folder: 'remote-extensionpack',
                name: 'vscode-remote-extensionpack',
                version: '0.3.2026120306',
              },
            ],
            releasePacker,
          ),
        ),
        [
          'remote-extensionpack: the manifest\'s Microsoft.VisualStudio.Code.PreRelease is missing, not "true"',
          "remote-extensionpack: the manifest's version is 0.1.0, not 0.3.2026120306",
        ].join('\n'),
      );
    });
  });
});
