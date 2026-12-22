import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {EDITOR_ENGINE} from './editor-floor.ts';
import {parse as parseYaml} from 'yaml';
import {
  baseUrlArguments,
  packageExtensions,
  PRERELEASE_OUTPUT,
  RELEASE_REF_VARIABLE,
  releaseReferenceOf,
} from './package-extensions.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('package-extensions', () => {
  /** The code-less pack's manifest fields, which pass the shipped-identity rules. */
  const PACK = {
    version: '0.1.0',
    extensionPack: ['remote-oss.remote-a'],
    publisher: 'remote-oss',
    name: 'vscode-remote-extensionpack',
    license: 'MIT',
    engines: {vscode: EDITOR_ENGINE},
  };
  let workspace: TemporaryWorkspace;
  let calls: Array<[string[], string]>;
  let listing: string;

  function recordingVsce(vsceArguments: string[], folder: string): string {
    calls.push([vsceArguments, path.relative(workspace.root, folder)]);
    return vsceArguments[0] === 'ls' ? listing : '';
  }

  /** The message `run` threw, or no error. */
  function thrownOf(work: () => void): string {
    try {
      work();
      return 'no error';
    } catch (error) {
      return (error as Error).message;
    }
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('package-extensions');
    workspace.writeManifest('remote-a', {
      version: '1.2.3',
      main: './dist/extension.js',
      publisher: 'remote-oss',
      name: 'remote-ssh',
      license: 'MIT',
      engines: {vscode: EDITOR_ENGINE},
    });
    workspace.write('packages/remote-a/dist/extension.js', '');
    workspace.writeManifest('remote-b');
    calls = [];
    listing = 'package.json\nLICENSE\ndist/extension.js\n';
  });

  afterEach(() => {
    workspace.remove();
  });

  it('packages every built extension without dependencies', () => {
    deepStrictEqual(packageExtensions(workspace.root, [], recordingVsce), [
      `remote-a: ${path.join('dist', 'remote-ssh-1.2.3.vsix')}`,
    ]);
  });

  it('passes over a built folder whose manifest names no main, such as a service bundle', () => {
    workspace.write('packages/remote-b/dist/proxy.js', '');
    deepStrictEqual(packageExtensions(workspace.root, [], recordingVsce), [
      `remote-a: ${path.join('dist', 'remote-ssh-1.2.3.vsix')}`,
    ]);
  });

  it('lists the files, then packages to the root dist folder', () => {
    packageExtensions(workspace.root, [], recordingVsce);
    deepStrictEqual(calls, [
      [['ls', '--no-dependencies'], path.join('packages', 'remote-a')],
      [
        [
          'package',
          '--no-dependencies',
          '--out',
          path.join(workspace.root, 'dist', 'remote-ssh-1.2.3.vsix'),
        ],
        path.join('packages', 'remote-a'),
      ],
    ]);
  });

  it('gives vsce the package folder as the base of the README links and images, so ../../docs resolves as on GitHub', () => {
    const github = {
      repository: {
        url: 'https://github.com/remote-oss/remote.git',
        directory: 'packages/remote-ssh',
      },
    };
    deepStrictEqual(
      [
        baseUrlArguments(github),
        baseUrlArguments({}),
        baseUrlArguments({
          repository: {url: 'https://example.org/x.git', directory: 'p'},
        }),
      ],
      [
        [
          '--baseContentUrl',
          'https://github.com/remote-oss/remote/blob/HEAD/packages/remote-ssh',
          '--baseImagesUrl',
          'https://github.com/remote-oss/remote/raw/HEAD/packages/remote-ssh',
        ],
        [],
        [],
      ],
    );
  });

  it("#3365: takes the release reference from the run, HEAD when the variable is unset or empty, and ci.yml's package step sets that variable", () => {
    const workflow = parseYaml(
      readFileSync(
        path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
        'utf8',
      ),
    ) as {
      jobs: {checks: {steps: Array<{run?: string; env?: object}>}};
    };
    const packageStep = workflow.jobs.checks.steps.find(step =>
      step.run?.startsWith('pnpm package'),
    );
    deepStrictEqual(
      [
        releaseReferenceOf({}),
        releaseReferenceOf({[RELEASE_REF_VARIABLE]: ''}),
        releaseReferenceOf({[RELEASE_REF_VARIABLE]: 'remote-ssh-v0.1.0'}),
        Object.keys(packageStep?.env ?? {}),
      ],
      ['HEAD', 'HEAD', 'remote-ssh-v0.1.0', [RELEASE_REF_VARIABLE]],
    );
  });

  it('reads a repository url with and without the .git suffix as the same repository', () => {
    deepStrictEqual(
      [
        'https://github.com/remote-oss/remote',
        'https://github.com/remote-oss/remote.git',
      ].map(url =>
        baseUrlArguments({repository: {url, directory: 'packages/remote-ssh'}}),
      ),
      [
        [
          '--baseContentUrl',
          'https://github.com/remote-oss/remote/blob/HEAD/packages/remote-ssh',
          '--baseImagesUrl',
          'https://github.com/remote-oss/remote/raw/HEAD/packages/remote-ssh',
        ],
        [
          '--baseContentUrl',
          'https://github.com/remote-oss/remote/blob/HEAD/packages/remote-ssh',
          '--baseImagesUrl',
          'https://github.com/remote-oss/remote/raw/HEAD/packages/remote-ssh',
        ],
      ],
    );
  });

  it('gives vsce no base for a manifest whose repository has a url and no directory, which would put the links at the repository root', () => {
    deepStrictEqual(
      baseUrlArguments({
        repository: {url: 'https://github.com/remote-oss/remote.git'},
      }),
      [],
    );
  });

  it('names the release tag instead of HEAD in both base URLs when the run gives one', () => {
    deepStrictEqual(
      baseUrlArguments(
        {
          repository: {
            url: 'https://github.com/remote-oss/remote.git',
            directory: 'packages/remote-ssh',
          },
        },
        'remote-ssh-v0.1.0',
      ),
      [
        '--baseContentUrl',
        'https://github.com/remote-oss/remote/blob/remote-ssh-v0.1.0/packages/remote-ssh',
        '--baseImagesUrl',
        'https://github.com/remote-oss/remote/raw/remote-ssh-v0.1.0/packages/remote-ssh',
      ],
    );
  });

  /** The manifest of `packages/remote-a`, shipped, with its repository folder. */
  function writeFolderManifest(): void {
    workspace.writeManifest('remote-a', {
      version: '1.2.3',
      main: './dist/extension.js',
      publisher: 'remote-oss',
      name: 'remote-ssh',
      license: 'MIT',
      engines: {vscode: EDITOR_ENGINE},
      repository: {
        type: 'git',
        url: 'https://github.com/remote-oss/remote.git',
        directory: 'packages/remote-a',
      },
    });
  }

  it('passes those flags on to vsce package for a manifest with a repository folder', () => {
    writeFolderManifest();
    packageExtensions(workspace.root, ['remote-a'], recordingVsce);
    deepStrictEqual(calls.at(-1)?.[0].slice(0, 6), [
      'package',
      '--no-dependencies',
      '--baseContentUrl',
      'https://github.com/remote-oss/remote/blob/HEAD/packages/remote-a',
      '--baseImagesUrl',
      'https://github.com/remote-oss/remote/raw/HEAD/packages/remote-a',
    ]);
  });

  it('passes the release tag the run names on to vsce package, in place of HEAD', () => {
    writeFolderManifest();
    packageExtensions(
      workspace.root,
      ['remote-a'],
      recordingVsce,
      'remote-ssh-v1.2.3',
    );
    deepStrictEqual(calls.at(-1)?.[0].slice(2, 6), [
      '--baseContentUrl',
      'https://github.com/remote-oss/remote/blob/remote-ssh-v1.2.3/packages/remote-a',
      '--baseImagesUrl',
      'https://github.com/remote-oss/remote/raw/remote-ssh-v1.2.3/packages/remote-a',
    ]);
  });

  it('rejects a manifest with no shipped identity, joining every problem, before vsce package', () => {
    workspace.write('packages/remote-b/package.json', {
      main: './dist/extension.js',
    });
    workspace.write('packages/remote-b/dist/extension.js', '');
    deepStrictEqual(
      [
        thrownOf(() =>
          packageExtensions(workspace.root, ['remote-b'], recordingVsce),
        ),
        calls,
      ],
      [
        [
          'packages/remote-b: the license is not MIT',
          'packages/remote-b: the publisher is not remote-oss',
          'packages/remote-b: . is not a shipped extension id',
          `packages/remote-b: engines.vscode is not ${EDITOR_ENGINE}`,
        ].join('\n'),
        [[['ls', '--no-dependencies'], path.join('packages', 'remote-b')]],
      ],
    );
  });

  it('rejects a listed Microsoft notices file before vsce package, and the fake vsce records no package call', () => {
    listing = 'package.json\nLICENSE\nThirdPartyNotices.txt\n';
    deepStrictEqual(
      [
        thrownOf(() => packageExtensions(workspace.root, [], recordingVsce)),
        calls,
      ],
      [
        'packages/remote-a: the VSIX holds ThirdPartyNotices.txt',
        [[['ls', '--no-dependencies'], path.join('packages', 'remote-a')]],
      ],
    );
  });

  it('creates the dist folder', () => {
    packageExtensions(workspace.root, [], recordingVsce);
    strictEqual(existsSync(path.join(workspace.root, 'dist')), true);
  });

  it('rejects a file list that holds node_modules', () => {
    listing = 'package.json\nnode_modules/left-pad/index.js\n';
    throws(() => packageExtensions(workspace.root, [], recordingVsce), {
      message:
        'packages/remote-a: the VSIX would hold node_modules/left-pad/index.js',
    });
  });

  it('rejects an extension whose bundle is not built', () => {
    throws(
      () => packageExtensions(workspace.root, ['remote-b'], recordingVsce),
      {
        message: 'packages/remote-b: no built main; run pnpm build',
      },
    );
  });

  it('rejects a folder that does not exist', () => {
    throws(
      () => packageExtensions(workspace.root, ['remote-typo'], recordingVsce),
      {
        message: 'no package folder packages/remote-typo',
      },
    );
  });

  it('packages a code-less pack, which has an extensionPack and no main, with no built bundle', () => {
    workspace.writeManifest('remote-pack', PACK);
    deepStrictEqual(
      packageExtensions(workspace.root, ['remote-pack'], recordingVsce),
      [
        `remote-pack: ${path.join('dist', 'vscode-remote-extensionpack-0.1.0.vsix')}`,
      ],
    );
  });

  it('still rejects a manifest that has neither a main nor an extensionPack', () => {
    workspace.writeManifest('remote-pack', {version: '0.1.0'});
    throws(
      () => packageExtensions(workspace.root, ['remote-pack'], recordingVsce),
      {message: 'packages/remote-pack: no built main; run pnpm build'},
    );
  });

  it('includes a code-less pack when no folder is named, beside the built extensions', () => {
    workspace.writeManifest('remote-pack', PACK);
    deepStrictEqual(packageExtensions(workspace.root, [], recordingVsce), [
      `remote-a: ${path.join('dist', 'remote-ssh-1.2.3.vsix')}`,
      `remote-pack: ${path.join('dist', 'vscode-remote-extensionpack-0.1.0.vsix')}`,
    ]);
  });

  it('runs vsce from the repository when no runner is given', () => {
    throws(
      () => packageExtensions(workspace.root, ['remote-a']),
      /vsce ls failed/,
    );
  });

  describe('pre-release mode (ADR-0017)', () => {
    const PRERELEASE = {
      version: '0.3.2026120306',
      changelog: (text: string) =>
        text.replace('## Next release', '## 0.3.2026120306 (pre-release)'),
    };
    const MANIFEST = 'packages/remote-a/package.json';
    const CHANGELOG = 'packages/remote-a/CHANGELOG.md';

    /** A vsce that records what the package folder's manifest and CHANGELOG held when it packed. */
    function packedFiles(): Array<[string, string]> {
      const seen: Array<[string, string]> = [];
      packageExtensions(
        workspace.root,
        ['remote-a'],
        (vsceArguments, folder) => {
          if (vsceArguments[0] === 'package') {
            seen.push([
              readFileSync(path.join(folder, 'package.json'), 'utf8'),
              existsSync(path.join(folder, 'CHANGELOG.md'))
                ? readFileSync(path.join(folder, 'CHANGELOG.md'), 'utf8')
                : 'none',
            ]);
          }
          return recordingVsce(vsceArguments, folder);
        },
        'HEAD',
        PRERELEASE,
      );
      return seen;
    }

    it('packs with --pre-release into dist/prerelease, named by the pre-release version', () => {
      const outcome = packageExtensions(
        workspace.root,
        ['remote-a'],
        recordingVsce,
        'HEAD',
        PRERELEASE,
      );
      deepStrictEqual(
        [outcome, calls.at(-1)],
        [
          [
            `remote-a: ${path.join(PRERELEASE_OUTPUT, 'remote-ssh-0.3.2026120306.vsix')}`,
          ],
          [
            [
              'package',
              '--no-dependencies',
              '--pre-release',
              '--out',
              path.join(
                workspace.root,
                PRERELEASE_OUTPUT,
                'remote-ssh-0.3.2026120306.vsix',
              ),
            ],
            path.join('packages', 'remote-a'),
          ],
        ],
      );
    });

    it('stamps the version and the CHANGELOG for the packing only, and puts both files back as they were', () => {
      workspace.write(CHANGELOG, '# Changelog\n\n## Next release\n\nA fix.\n');
      const manifestBefore = readFileSync(
        path.join(workspace.root, MANIFEST),
        'utf8',
      );
      const [packed] = packedFiles();
      deepStrictEqual(
        [
          (JSON.parse(String(packed?.[0])) as {version: string}).version,
          packed?.[1],
          readFileSync(path.join(workspace.root, MANIFEST), 'utf8'),
          readFileSync(path.join(workspace.root, CHANGELOG), 'utf8'),
        ],
        [
          '0.3.2026120306',
          '# Changelog\n\n## 0.3.2026120306 (pre-release)\n\nA fix.\n',
          manifestBefore,
          '# Changelog\n\n## Next release\n\nA fix.\n',
        ],
      );
    });

    it('stamps only the manifest of a package folder without a CHANGELOG, such as the pack', () => {
      deepStrictEqual(
        packedFiles().map(([, changelog]) => changelog),
        ['none'],
      );
    });

    it('puts the files back when vsce fails, and passes its error on', () => {
      workspace.write(CHANGELOG, '## Next release\n');
      const manifestBefore = readFileSync(
        path.join(workspace.root, MANIFEST),
        'utf8',
      );
      const failure = thrownOf(() =>
        packageExtensions(
          workspace.root,
          ['remote-a'],
          vsceArguments => {
            if (vsceArguments[0] === 'package') {
              throw new Error('vsce package failed');
            }
            return listing;
          },
          'HEAD',
          PRERELEASE,
        ),
      );
      deepStrictEqual(
        [
          failure,
          readFileSync(path.join(workspace.root, MANIFEST), 'utf8'),
          readFileSync(path.join(workspace.root, CHANGELOG), 'utf8'),
        ],
        ['vsce package failed', manifestBefore, '## Next release\n'],
      );
    });
  });
});
