import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  checkGenerated,
  EXTENSIONS,
  generate,
  githubAnchor,
  navigationOf,
  pagesBelow,
  pagesOf,
  plainProse,
  releasesPage,
  rewriteLinks,
  routesOf,
} from './site.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('site (card #3382)', () => {
  let workspace: TemporaryWorkspace;

  /** The files of a small repository: every published source, with one guide folder each for SSH and containers. */
  beforeEach(() => {
    workspace = new TemporaryWorkspace('site');
    workspace.write('README.md', '# remote-oss\n');
    workspace.write('DEVELOPMENT.md', '# Development\n');
    for (const extension of EXTENSIONS) {
      workspace.write(extension.readme, `# ${extension.title} readme\n`);
      workspace.write(
        extension.changelog,
        `# Changelog\n\n## 0.1.0\n\n### What's in this release\n\nThe notes of ${extension.title}.\n`,
      );
    }
    workspace.write('docs/remote-ssh/README.md', '# SSH guide\n');
    workspace.write(
      'docs/remote-ssh/getting-started.md',
      '# Getting started\n',
    );
    workspace.write('docs/remote-containers/README.md', '# Containers guide\n');
    workspace.write('docs/architecture/layout.md', '# Layout\n');
    workspace.write('packages/remote-wsl/README.md', '# WSL\n');
    workspace.write('LICENSE', 'MIT\n');
    workspace.write('assets/hero.png', 'png');
    workspace.write('assets/icons/remote-ssh.png', 'png');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('publishes the landing page, each extension and its guides, the releases and the developer guide, and not WSL', () => {
    deepStrictEqual(
      pagesOf(workspace.root).map(each => each.page),
      [
        'index.md',
        'remote-ssh/index.md',
        'remote-ssh/guide/index.md',
        'remote-ssh/guide/getting-started.md',
        'dev-containers/index.md',
        'dev-containers/guide/index.md',
        'remote-explorer/index.md',
        'ssh-config-editing/index.md',
        'extension-pack/index.md',
        'releases/index.md',
        'development/index.md',
      ],
    );
  });

  it('routes each published source to its page: an index to its folder, a guide to its name', () => {
    const routes = routesOf(workspace.root);
    deepStrictEqual(
      [
        'README.md',
        'packages/remote-ssh/README.md',
        'docs/remote-ssh/README.md',
        'docs/remote-ssh/getting-started.md',
        'packages/remote-ssh-edit/README.md',
        'DEVELOPMENT.md',
        'packages/remote-wsl/README.md',
      ].map(source => routes.get(source)),
      [
        '/',
        '/remote-ssh/',
        '/remote-ssh/guide/',
        '/remote-ssh/guide/getting-started',
        '/ssh-config-editing/',
        '/development/',
        undefined,
      ],
    );
  });

  describe('links', () => {
    function rewritten(from: string, text: string): string[] {
      const result = rewriteLinks(
        workspace.root,
        from,
        text,
        routesOf(workspace.root),
      );
      return [result.text, ...result.problems];
    }

    it('a link to a published file is the link to its page, with its anchor, and #readme on a folder is the page', () => {
      deepStrictEqual(
        rewritten(
          'packages/remote-explorer/README.md',
          '[ssh](../remote-ssh#readme) and [start](../../docs/remote-ssh/getting-started.md#first) and [home](../../README.md)',
        ),
        [
          '[ssh](/remote-ssh/) and [start](/remote-ssh/guide/getting-started#first) and [home](/)',
        ],
      );
    });

    it('a guide links its sibling by name and an image of assets/ by its published path, in markdown and in html', () => {
      deepStrictEqual(
        rewritten(
          'docs/remote-ssh/README.md',
          '[next](getting-started.md)\n![icon](../../assets/icons/remote-ssh.png)\n<img src="../../assets/hero.png" width="10">\n<a href="getting-started.md">go</a>',
        ),
        [
          '[next](/remote-ssh/guide/getting-started)\n![icon](/assets/icons/remote-ssh.png)\n<img src="/assets/hero.png" width="10">\n<a href="/remote-ssh/guide/getting-started">go</a>',
        ],
      );
    });

    it('a path that is not published is a link to GitHub, a file as blob and a folder as tree', () => {
      deepStrictEqual(
        rewritten(
          'packages/remote-ssh/README.md',
          '[licence](LICENSE) and [WSL](../remote-wsl#readme) and [folder](../remote-wsl)',
        ),
        [
          '[licence](https://github.com/remote-oss/remote/blob/main/packages/remote-ssh/LICENSE) and [WSL](https://github.com/remote-oss/remote/tree/main/packages/remote-wsl#readme) and [folder](https://github.com/remote-oss/remote/tree/main/packages/remote-wsl)',
        ],
      );
    });

    it('an address, an anchor in the page and an absolute path stay as written', () => {
      const text =
        '[a](https://example.org/x) [b](mailto:x@example.org) [c](#top) [d](/already) [e](//cdn.example.org/x)';
      deepStrictEqual(rewritten('README.md', text), [text]);
    });

    it('a link to a design document is a problem, the link still written, and one out of the repository is a problem', () => {
      deepStrictEqual(
        rewritten(
          'DEVELOPMENT.md',
          '[layout](docs/architecture/layout.md) and [out](../outside.md)',
        ),
        [
          '[layout](https://github.com/remote-oss/remote/blob/main/docs/architecture/layout.md) and [out](../outside.md)',
          'DEVELOPMENT.md: docs/architecture/layout.md links to docs/architecture/layout.md, a design document',
          'DEVELOPMENT.md: ../outside.md leaves the repository',
        ],
      );
    });

    it('a code fence is left as it is, links and words in angle brackets included', () => {
      const fence = '```sh\n[x](LICENSE) <host> {{y}}\n```';
      deepStrictEqual(rewritten('README.md', fence), [fence]);
    });
  });

  describe('plain prose', () => {
    it('a word in angle brackets that is no HTML element, and a double brace, become text; markup, autolinks and inline code stay', () => {
      deepStrictEqual(
        [
          plainProse('connect to <host> or </host> with {{value}}'),
          plainProse('<a href="x">link</a> <img src="y"> <b>bold</b> <br>'),
          plainProse('see <https://example.org/x> and <mailto:a@b.c>'),
          plainProse('code `<host> {{x}}` and <host>'),
        ],
        [
          'connect to &lt;host&gt; or &lt;/host&gt; with &#123;&#123;value}}',
          '<a href="x">link</a> <img src="y"> <b>bold</b> <br>',
          'see <https://example.org/x> and <mailto:a@b.c>',
          'code `<host> {{x}}` and &lt;host&gt;',
        ],
      );
    });
  });

  describe('releases', () => {
    it('lists each extension in order with each version of its changelog, the headings of the notes one level down', () => {
      workspace.write(
        'packages/remote-ssh/CHANGELOG.md',
        "# Changelog\n\n## 0.2.0\n\n### Fixed\n\nA fix, see [the guide](../../docs/remote-ssh/README.md).\n\n## 0.1.0\n\n### What's in this release\n\nFirst.\n",
      );
      const page = releasesPage(workspace.root, routesOf(workspace.root));
      deepStrictEqual(
        [
          page.problems,
          page.text.split('\n').filter(line => line.startsWith('#')),
          page.text.includes('A fix, see [the guide](/remote-ssh/guide/).'),
        ],
        [
          [],
          [
            '# Releases',
            '## Remote - SSH',
            '### Remote - SSH 0.2.0',
            '#### Fixed',
            '### Remote - SSH 0.1.0',
            "#### What's in this release",
            '## Dev Containers',
            '### Dev Containers 0.1.0',
            "#### What's in this release",
            '## Remote Explorer',
            '### Remote Explorer 0.1.0',
            "#### What's in this release",
            '## Remote - SSH: Editing Configuration Files',
            '### Remote - SSH: Editing Configuration Files 0.1.0',
            "#### What's in this release",
            '## Remote Development',
            '### Remote Development 0.1.0',
            "#### What's in this release",
          ],
          true,
        ],
      );
    });

    it('names a changelog that is missing', () => {
      const bare = new TemporaryWorkspace('site-bare');
      try {
        deepStrictEqual(
          releasesPage(bare.root, new Map()).problems,
          EXTENSIONS.map(extension => `${extension.changelog}: no such file`),
        );
      } finally {
        bare.remove();
      }
    });
  });

  describe('the generated folder', () => {
    it('is the published pages, the images of assets/ under public/ and the custom domain, with a stale file gone', () => {
      mkdirSync(path.join(workspace.root, 'site/.generated'), {
        recursive: true,
      });
      writeFileSync(
        path.join(workspace.root, 'site/.generated/stale.md'),
        'old',
      );
      const problems = generate(workspace.root);
      const folder = path.join(workspace.root, 'site/.generated');
      deepStrictEqual(
        [
          problems,
          pagesBelow(folder),
          existsSync(path.join(folder, 'public/assets/hero.png')),
          existsSync(path.join(folder, 'public/assets/icons/remote-ssh.png')),
          readFileSync(path.join(folder, 'public/CNAME'), 'utf8'),
          checkGenerated(workspace.root),
        ],
        [
          [],
          [
            'dev-containers/guide/index.md',
            'dev-containers/index.md',
            'development/index.md',
            'extension-pack/index.md',
            'index.md',
            'releases/index.md',
            'remote-explorer/index.md',
            'remote-ssh/guide/getting-started.md',
            'remote-ssh/guide/index.md',
            'remote-ssh/index.md',
            'ssh-config-editing/index.md',
          ],
          true,
          true,
          'remote-oss.org\n',
          [],
        ],
      );
    });

    it('reports the problems of the links, and a published source that is missing', () => {
      workspace.write(
        'DEVELOPMENT.md',
        '[layout](docs/architecture/layout.md)\n',
      );
      const bare = new TemporaryWorkspace('site-bare');
      try {
        bare.write('README.md', '# x\n');
        deepStrictEqual(
          [
            generate(workspace.root),
            generate(bare.root).includes(
              'packages/remote-ssh/README.md: no such file',
            ),
          ],
          [
            [
              'DEVELOPMENT.md: docs/architecture/layout.md links to docs/architecture/layout.md, a design document',
            ],
            true,
          ],
        );
      } finally {
        bare.remove();
      }
    });

    it('the check names a page outside the published set, a page of the set that is missing, and a page that links into a design folder', () => {
      generate(workspace.root);
      const folder = path.join(workspace.root, 'site/.generated');
      writeFileSync(path.join(folder, 'extra.md'), 'x');
      writeFileSync(
        path.join(folder, 'development/index.md'),
        '[z](/docs/adr)',
      );
      writeFileSync(
        path.join(folder, 'index.md'),
        '[x](/docs/adr/0001.md) [y](https://github.com/remote-oss/remote/blob/main/docs/architecture/layout.md)',
      );
      deepStrictEqual(checkGenerated(workspace.root), [
        'extra.md is not in the published set',
        'development/index.md links into docs/adr',
        'index.md links into docs/adr',
        'index.md links into docs/architecture',
      ]);
    });

    it('the check names a custom-domain file that is missing or names another domain', () => {
      generate(workspace.root);
      const domain = path.join(workspace.root, 'site/.generated/public/CNAME');
      writeFileSync(domain, 'example.org\n');
      const other = checkGenerated(workspace.root);
      rmSync(domain);
      deepStrictEqual(
        [other, checkGenerated(workspace.root)],
        [
          ['public/CNAME does not name remote-oss.org'],
          ['public/CNAME does not name remote-oss.org'],
        ],
      );
    });

    it('pages below a folder leave out public/ and the folders that start with a dot', () => {
      const folder = path.join(workspace.root, 'pages');
      workspace.write('pages/a.md', '');
      workspace.write('pages/sub/b.md', '');
      workspace.write('pages/public/c.md', '');
      workspace.write('pages/.vitepress/d.md', '');
      workspace.write('pages/e.txt', '');
      deepStrictEqual(pagesBelow(folder), ['a.md', 'sub/b.md']);
    });
  });

  it('makes the anchor of a heading as GitHub does', () => {
    deepStrictEqual(
      [
        githubAnchor('1. Install the extension'),
        githubAnchor("When the dev container can't be set up"),
        githubAnchor('The `remote.SSH.path` setting: a_b-c'),
        githubAnchor('  Über uns  '),
      ],
      [
        '1-install-the-extension',
        'when-the-dev-container-cant-be-set-up',
        'the-remotesshpath-setting-a_b-c',
        'über-uns',
      ],
    );
  });

  it('the navigation is the extensions, the releases, the developer guide and GitHub, and the guides of the two that have them', () => {
    const navigation = navigationOf(workspace.root);
    deepStrictEqual(
      [
        navigation.nav.map(each =>
          'items' in each ? each.items.map(item => item.link) : each.link,
        ),
        navigation.sidebar,
      ],
      [
        [
          [
            '/remote-ssh/',
            '/dev-containers/',
            '/remote-explorer/',
            '/ssh-config-editing/',
            '/extension-pack/',
          ],
          '/releases/',
          '/development/',
          'https://github.com/remote-oss/remote',
        ],
        {
          '/remote-ssh/': [
            {text: 'Overview', link: '/remote-ssh/'},
            {text: 'Guide', link: '/remote-ssh/guide/'},
            {
              text: 'Getting started',
              link: '/remote-ssh/guide/getting-started',
            },
          ],
          '/dev-containers/': [
            {text: 'Overview', link: '/dev-containers/'},
            {text: 'Guide', link: '/dev-containers/guide/'},
          ],
        },
      ],
    );
  });

  it('the repository itself: every published source exists, and each page the site names is a page of the set', () => {
    const missing = pagesOf(REPOSITORY_ROOT).flatMap(each =>
      each.source === undefined ||
      existsSync(path.join(REPOSITORY_ROOT, each.source))
        ? []
        : [each.source],
    );
    const routes = [...routesOf(REPOSITORY_ROOT).values()];
    deepStrictEqual(
      [
        missing,
        routes.includes('/'),
        routes.includes('/development/'),
        routes.includes('/remote-ssh/guide/'),
      ],
      [[], true, true, true],
    );
  });
});
