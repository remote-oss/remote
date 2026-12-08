import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {EDITOR_ENGINE} from './editor-floor.ts';
import {
  BASE_BUNDLE_LEFT_OUT,
  BUNDLED_DEPENDENCY_FOLDERS,
  GALLERY_BANNER_COLOURS,
  SHIPPED_EXTENSION_IDS,
  vsixProblems,
} from './vsix-rules.ts';
import {REPOSITORY_ROOT} from './repository.ts';

describe('vsix-rules', () => {
  const manifest = {
    name: 'remote-ssh',
    publisher: 'remote-oss',
    license: 'MIT',
    engines: {vscode: EDITOR_ENGINE},
  };
  const files = ['package.json', 'LICENSE', 'dist/extension.js'];

  it('tooling-95: the shipped manifest and file list have no problems', () => {
    deepStrictEqual(vsixProblems('remote-ssh', manifest, files), []);
  });

  it('tooling-95: a missing LICENSE is a problem, and one in a subfolder is not at the root', () => {
    deepStrictEqual(
      [
        vsixProblems('remote-ssh', manifest, [
          'package.json',
          'dist/extension.js',
        ]),
        vsixProblems('remote-ssh', manifest, [
          'package.json',
          'resources/LICENSE',
        ]),
      ],
      [
        [
          'packages/remote-ssh: no LICENSE, LICENSE.md or LICENSE.txt at the package root',
        ],
        [
          'packages/remote-ssh: no LICENSE, LICENSE.md or LICENSE.txt at the package root',
        ],
      ],
    );
  });

  it('tooling-95: a license other than MIT, or no license, is a problem', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-ssh',
          {
            ...manifest,
            license: 'Apache-2.0',
          },
          files,
        ),
        vsixProblems(
          'remote-ssh',
          {
            name: 'remote-ssh',
            publisher: 'remote-oss',
            engines: {vscode: EDITOR_ENGINE},
          },
          files,
        ),
      ],
      [
        ['packages/remote-ssh: the license is not MIT'],
        ['packages/remote-ssh: the license is not MIT'],
      ],
    );
  });

  it('ruling-3397-store-pages: a MAINTAINERS.md in the VSIX, at its root or below, is a problem, and the package folders hold one each beside a README with no maintainers block', () => {
    const packages = path.join(REPOSITORY_ROOT, 'packages');
    // The extensions' READMEs are store pages; the libraries' are the repository's own.
    const folders = readdirSync(packages).filter(
      folder =>
        folder.startsWith('remote-') &&
        existsSync(path.join(packages, folder, 'README.md')),
    );
    deepStrictEqual(
      [
        vsixProblems('remote-ssh', manifest, [...files, 'MAINTAINERS.md']),
        vsixProblems('remote-ssh', manifest, [...files, 'docs/MAINTAINERS.md']),
        folders.filter(folder =>
          readFileSync(
            path.join(packages, folder, 'README.md'),
            'utf8',
          ).includes('For maintainers'),
        ),
        folders.filter(
          folder => !existsSync(path.join(packages, folder, 'MAINTAINERS.md')),
        ),
      ],
      [
        ['packages/remote-ssh: the VSIX holds MAINTAINERS.md'],
        ['packages/remote-ssh: the VSIX holds docs/MAINTAINERS.md'],
        [],
        [],
      ],
    );
  });

  it('tooling-95: a Microsoft notices file is a problem by name, and .rtf anywhere', () => {
    deepStrictEqual(
      [
        vsixProblems('remote-ssh', manifest, [
          ...files,
          'ThirdPartyNotices.txt',
        ]),
        vsixProblems('remote-ssh', manifest, [
          'package.json',
          'LICENSE',
          'docs/eula-notes.rtf',
          'notes/third-party.txt',
        ]),
        vsixProblems('remote-ssh', manifest, [
          ...files,
          'resources/LICENSE-Microsoft.txt',
          'notes/eula',
        ]),
      ],
      [
        ['packages/remote-ssh: the VSIX holds ThirdPartyNotices.txt'],
        ['packages/remote-ssh: the VSIX holds docs/eula-notes.rtf'],
        [
          'packages/remote-ssh: the VSIX holds resources/LICENSE-Microsoft.txt',
          'packages/remote-ssh: the VSIX holds notes/eula',
        ],
      ],
    );
  });

  it('tooling-95: the bundled dependency folder is the one named for ADR-0005', () => {
    deepStrictEqual(BUNDLED_DEPENDENCY_FOLDERS, ['dist/devcontainers-cli/']);
  });

  it('tooling-95: a licence or notices file under a bundled dependency folder passes', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          [
            'package.json',
            'LICENSE',
            'dist/extension.js',
            'dist/devcontainers-cli/ThirdPartyNotices.txt',
            'dist/devcontainers-cli/LICENSE.txt',
          ],
        ),
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          ['package.json', 'LICENSE', 'dist/devcontainers-cli/LICENSE.txt'],
        ),
      ],
      [[], []],
    );
  });

  it('tooling-95: the same names at a VSIX root, in another folder, or EULA.rtf, fail, in any package', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          [...files, 'ThirdPartyNotices.txt'],
        ),
        vsixProblems(
          'remote-ssh-edit',
          {...manifest, name: 'remote-ssh-edit'},
          [...files, 'ThirdPartyNotices.txt'],
        ),
        vsixProblems('remote-ssh', manifest, [
          ...files,
          'dist/ThirdPartyNotices.txt',
        ]),
        vsixProblems('remote-ssh', manifest, [...files, 'EULA.rtf']),
      ],
      [
        ['packages/remote-containers: the VSIX holds ThirdPartyNotices.txt'],
        ['packages/remote-ssh-edit: the VSIX holds ThirdPartyNotices.txt'],
        ['packages/remote-ssh: the VSIX holds dist/ThirdPartyNotices.txt'],
        ['packages/remote-ssh: the VSIX holds EULA.rtf'],
      ],
    );
  });

  it('tooling-95: the Microsoft, EULA and .rtf forms fail even under a bundled dependency folder', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          [...files, 'dist/devcontainers-cli/EULA.rtf'],
        ),
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          [...files, 'dist/devcontainers-cli/LICENSE-MS.txt'],
        ),
        vsixProblems(
          'remote-containers',
          {...manifest, name: 'remote-containers'},
          [...files, 'dist/devcontainers-cli/docs/terms.rtf'],
        ),
      ],
      [
        [
          'packages/remote-containers: the VSIX holds dist/devcontainers-cli/EULA.rtf',
        ],
        [
          'packages/remote-containers: the VSIX holds dist/devcontainers-cli/LICENSE-MS.txt',
        ],
        [
          'packages/remote-containers: the VSIX holds dist/devcontainers-cli/docs/terms.rtf',
        ],
      ],
    );
  });

  it('tooling-95: NOTICE.md does not match the notices rule', () => {
    deepStrictEqual(
      vsixProblems('remote-ssh-edit', {...manifest, name: 'remote-ssh-edit'}, [
        'package.json',
        'LICENSE',
        'NOTICE.md',
      ]),
      [],
    );
  });

  it('tooling-95: a foreign publisher, or an id that is not shipped, is a problem', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-ssh',
          {
            ...manifest,
            publisher: 'foreign',
          },
          files,
        ),
        vsixProblems(
          'remote-ssh',
          {
            ...manifest,
            name: 'remote-not-shipped',
          },
          files,
        ),
      ],
      [
        [
          'packages/remote-ssh: the publisher is not remote-oss',
          'packages/remote-ssh: foreign.remote-ssh is not a shipped extension id',
        ],
        [
          'packages/remote-ssh: remote-oss.remote-not-shipped is not a shipped extension id',
        ],
      ],
    );
  });

  it('tooling-95: an engines value off the floor, or none, is a problem', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-ssh',
          {
            ...manifest,
            engines: {vscode: '^1.124.0'},
          },
          files,
        ),
        vsixProblems(
          'remote-ssh',
          {
            name: 'remote-ssh',
            publisher: 'remote-oss',
            license: 'MIT',
          },
          files,
        ),
      ],
      [
        [`packages/remote-ssh: engines.vscode is not ${EDITOR_ENGINE}`],
        [`packages/remote-ssh: engines.vscode is not ${EDITOR_ENGINE}`],
      ],
    );
  });

  it('tooling-95: an icon that is not in the list, or not a PNG, is a problem', () => {
    deepStrictEqual(
      [
        vsixProblems('remote-ssh', {...manifest, icon: 'icon.png'}, files),
        vsixProblems(
          'remote-ssh',
          {
            ...manifest,
            icon: 'icon.svg',
          },
          ['package.json', 'LICENSE', 'icon.svg'],
        ),
      ],
      [
        ['packages/remote-ssh: the icon icon.png is not in the VSIX'],
        ['packages/remote-ssh: the icon icon.svg is not a PNG'],
      ],
    );
  });

  it('tooling-95: a galleryBanner off the table colour is a problem, and the table colour, or none, passes', () => {
    deepStrictEqual(
      [
        vsixProblems(
          'remote-ssh',
          {...manifest, galleryBanner: {color: '#123456', theme: 'dark'}},
          files,
        ),
        vsixProblems(
          'remote-ssh',
          {...manifest, galleryBanner: {color: '#CF8A00', theme: 'dark'}},
          files,
        ),
        vsixProblems('remote-ssh', manifest, files),
      ],
      [
        [
          'packages/remote-ssh: the galleryBanner colour is #123456, the table holds #CF8A00',
        ],
        [],
        [],
      ],
    );
  });

  it('ruling-3373-readmes: each README icon under assets/icons/ is the byte-for-byte copy of its package icon, and no package icon lacks its copy', () => {
    const copies = path.join(REPOSITORY_ROOT, 'assets', 'icons');
    const packages = path.join(REPOSITORY_ROOT, 'packages');
    // remote-server's package icon comes with its package (#3355); until then its README copy is the only one.
    const ofPackages = readdirSync(packages).filter(folder =>
      existsSync(path.join(packages, folder, 'icon.png')),
    );
    const differing = readdirSync(copies)
      .map(file => file.replace(/\.png$/, ''))
      .filter(folder => existsSync(path.join(packages, folder, 'icon.png')))
      .filter(
        folder =>
          !readFileSync(path.join(copies, `${folder}.png`)).equals(
            readFileSync(path.join(packages, folder, 'icon.png')),
          ),
      );
    const missing = ofPackages.filter(
      folder => !existsSync(path.join(copies, `${folder}.png`)),
    );
    deepStrictEqual([differing, missing], [[], []]);
  });

  it('tooling-95: the banner colour table is the user icon table, all seven extensions', () => {
    deepStrictEqual(GALLERY_BANNER_COLOURS, {
      'remote-oss.remote-containers': '#E2552B',
      'remote-oss.remote-explorer': '#C9357F',
      'remote-oss.vscode-remote-extensionpack': '#0E9F77',
      'remote-oss.remote-server': '#4A5868',
      'remote-oss.remote-ssh-edit': '#6B4FD8',
      'remote-oss.remote-ssh': '#CF8A00',
      'remote-oss.remote-wsl': '#1C7FD6',
    });
  });

  it('tooling-95: the shipped ids are the release one and 0.2 set, WSL and the tunnels client', () => {
    deepStrictEqual(SHIPPED_EXTENSION_IDS, [
      'remote-oss.remote-containers',
      'remote-oss.remote-server',
      'remote-oss.remote-ssh',
      'remote-oss.remote-ssh-edit',
      'remote-oss.remote-explorer',
      'remote-oss.vscode-remote-extensionpack',
      'remote-oss.remote-wsl',
    ]);
  });

  it('c2501-base-bundle-part: the base-bundle list is the remote-containers id alone', () => {
    deepStrictEqual(BASE_BUNDLE_LEFT_OUT, ['remote-oss.remote-containers']);
  });

  it('c2501-base-bundle-part: the remote-containers VSIX holds its locale bundles but not the English base table', () => {
    const containers = {...manifest, name: 'remote-containers'};
    deepStrictEqual(
      [
        vsixProblems('remote-containers', containers, [
          ...files,
          'l10n/bundle.l10n.json',
        ]),
        vsixProblems('remote-containers', containers, [
          ...files,
          'l10n/bundle.l10n.de.json',
        ]),
        vsixProblems('remote-ssh', manifest, [
          ...files,
          'l10n/bundle.l10n.json',
        ]),
      ],
      [
        [
          'packages/remote-containers: remote-oss.remote-containers ships l10n/bundle.l10n.json, the English base table; only its locale bundles ship',
        ],
        [],
        [],
      ],
    );
  });

  it('tooling-95: the l10n tables sit in the folder the manifest names, a table outside it is a problem, and no table passes', () => {
    const wslManifest = {...manifest, name: 'remote-wsl', l10n: './l10n'};
    deepStrictEqual(
      [
        vsixProblems('remote-wsl', wslManifest, [
          ...files,
          'l10n/bundle.l10n.json',
          'l10n/bundle.l10n.de.json',
        ]),
        vsixProblems('remote-wsl', wslManifest, [
          ...files,
          'locales/bundle.l10n.de.json',
        ]),
        vsixProblems('remote-wsl', wslManifest, files),
      ],
      [
        [],
        [
          'packages/remote-wsl: locales/bundle.l10n.de.json is an l10n table outside l10n, the folder the manifest names',
        ],
        [],
      ],
    );
  });
});
