import {deepStrictEqual} from 'node:assert';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {
  chatUsages,
  checkPublicSurface,
  marketplaceTestWording,
  marketplaceTexts,
} from './public-surface.ts';
import {EXTENSION_FOLDERS, REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('public-surface', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('public-surface');
    workspace.writeManifest('remote-x');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('passes a tree whose shipped files speak as a product', () => {
    workspace.write(
      'packages/remote-x/README.md',
      '# remote-x\n\nWork anywhere.\n',
    );
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  const FILES = [
    'icon.svg',
    'README.md',
    'CHANGELOG.md',
    'package.nls.json',
    'package.nls.de.json',
    'l10n/bundle.l10n.json',
    'syntaxes/grammar.json',
    'language-configuration.json',
    'package.json',
  ];
  for (const file of FILES) {
    it(`reports process wording in packages/remote-x/${file}`, () => {
      workspace.write(
        `packages/remote-x/${file}`,
        'Line one.\nSee the card.\n',
      );
      deepStrictEqual(
        checkPublicSurface(workspace.root).map(problem =>
          problem.slice(0, problem.indexOf(' is wording')),
        ),
        [`packages/remote-x/${file}:2: 'card'`],
      );
    });
  }

  it('R-31: an aka.ms address in a localisation bundle fails, naming the file and the address', () => {
    workspace.write(
      'packages/remote-x/l10n/bundle.l10n.json',
      '{\n  "learn": "See [more](https://aka.ms/x)."\n}\n',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is an address')),
      ),
      ["packages/remote-x/l10n/bundle.l10n.json:2: 'https://aka.ms/x'"],
    );
  });

  it('R-31: an aka.ms address in package.nls fails too', () => {
    workspace.write(
      'packages/remote-x/package.nls.json',
      '{"learn": "http://aka.ms/devcontainer"}\n',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is an address')),
      ),
      ["packages/remote-x/package.nls.json:1: 'http://aka.ms/devcontainer'"],
    );
  });

  it('R-31: an address of our own passes', () => {
    workspace.write(
      'packages/remote-x/l10n/bundle.l10n.json',
      '{"learn": "https://github.com/remote-oss/remote/blob/main/README.md"}\n',
    );
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('R-31: the repository’s shipped files hold no aka.ms address', () => {
    deepStrictEqual(
      checkPublicSurface(REPOSITORY_ROOT).filter(problem =>
        problem.includes('aka.ms'),
      ),
      [],
    );
  });

  it('reports the line of each match', () => {
    workspace.write(
      'packages/remote-x/README.md',
      'Ok.\n\nThe worker.\nThe lab.\n',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      [
        "packages/remote-x/README.md:3: 'worker'",
        "packages/remote-x/README.md:4: 'lab'",
      ],
    );
  });

  it('reports a phrase that wraps over a line end at the line where it starts', () => {
    workspace.write('packages/remote-x/README.md', 'as the\nreference does\n');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["packages/remote-x/README.md:1: 'the reference'"],
    );
  });

  it('leaves the licence texts of third parties alone', () => {
    workspace.write(
      'packages/remote-x/ThirdPartyNotices.txt',
      'Microsoft Corporation\n',
    );
    workspace.write('packages/remote-x/NOTICE.md', 'Microsoft Corporation\n');
    workspace.write('packages/remote-x/LICENSE', 'Microsoft Corporation\n');
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('leaves a service alone, which ships to no user', () => {
    workspace.write('packages/tunnel-relay/package.json', {
      dependencies: {'@microsoft/dev-tunnels-ssh': '3.12.29'},
    });
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('leaves files that do not ship alone', () => {
    workspace.write('packages/remote-x/identifiers.json', {source: 'the card'});
    workspace.write('packages/remote-x/coverage.json', {note: 'the card'});
    workspace.write(
      'packages/remote-x/test/fixtures/other.json',
      '{"note": "the card"}',
    );
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('reports process wording in the shipped identifier inventory of a fidelity test', () => {
    workspace.write(
      'packages/remote-x/test/fixtures/identity-inventory.json',
      '{"commands": [{"id": "acme.open", "title": "the card of the worker"}]}',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      [
        "packages/remote-x/test/fixtures/identity-inventory.json:1: 'card'",
        "packages/remote-x/test/fixtures/identity-inventory.json:1: 'worker'",
      ],
    );
  });

  it('checks the user documentation of an extension', () => {
    workspace.write('docs/remote-ssh/connect.md', 'Ask the worker.\n');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["docs/remote-ssh/connect.md:1: 'worker'"],
    );
  });

  it('checks the documentation assets under docs/, the hero images of #3369 among them', () => {
    workspace.write('docs/assets/hero.svg', '<svg>the worker</svg>\n');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["docs/assets/hero.svg:1: 'worker'"],
    );
  });

  it('ruling-3361-icons: the repository icon sources and documentation assets hold no process wording and no foreign address', () => {
    deepStrictEqual(
      checkPublicSurface(REPOSITORY_ROOT).filter(problem =>
        /icon\.svg$|docs\/assets\//.test(problem),
      ),
      [],
    );
  });

  it('leaves the working documents alone', () => {
    workspace.write(
      'docs/architecture/design.md',
      'The worker and the card.\n',
    );
    workspace.write('docs/adr/0001-x.md', 'The worker and the card.\n');
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('reports process wording in the pull request template', () => {
    workspace.write(
      '.github/pull_request_template.md',
      'Line one.\nSee the card.\n',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      [".github/pull_request_template.md:2: 'card'"],
    );
  });

  it('reports process wording in the root contributing guide', () => {
    workspace.write('CONTRIBUTING.md', 'Line one.\nAsk the worker.\n');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["CONTRIBUTING.md:2: 'worker'"],
    );
  });

  it('reports process wording in the root README, image alt text included', () => {
    workspace.write(
      'README.md',
      '# x\n\n<img src="assets/hero.png" alt="See the card.">\n',
    );
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["README.md:3: 'card'"],
    );
  });

  it('reports process wording in DEVELOPMENT.md', () => {
    workspace.write('DEVELOPMENT.md', 'Line one.\nAsk the worker.\n');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["DEVELOPMENT.md:2: 'worker'"],
    );
  });

  it('reports process wording in the metadata of an SVG under assets/, at any depth, and leaves a PNG alone', () => {
    workspace.write(
      'assets/hero.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><metadata>See the card.</metadata></svg>\n',
    );
    workspace.write(
      'assets/icons/remote-x.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><!-- the worker --></svg>\n',
    );
    workspace.write('assets/hero.png', 'the worker and the card');
    deepStrictEqual(
      checkPublicSurface(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is wording')),
      ),
      ["assets/hero.svg:1: 'card'", "assets/icons/remote-x.svg:1: 'worker'"],
    );
  });

  it('passes a root README and an SVG under assets/ that speak as a product', () => {
    workspace.write('README.md', '# x\n\nWork anywhere.\n');
    workspace.write(
      'assets/hero.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
    );
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('passes a contributing guide and template that speak as a product', () => {
    workspace.write('.github/pull_request_template.md', 'What changes.\n');
    workspace.write('CONTRIBUTING.md', 'Answer the six questions.\n');
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  it('passes a tree without a docs folder', () => {
    deepStrictEqual(checkPublicSurface(workspace.root), []);
  });

  describe('#3834: an extension’s README and CHANGELOG carry no heading about testing and no word of the testing', () => {
    /** The findings of `marketplaceTestWording`, each up to its reason. */
    function findings(): string[] {
      return marketplaceTestWording(workspace.root).map(problem =>
        problem.slice(0, problem.indexOf(' is a ')),
      );
    }

    const WORDS = [
      {word: 'harness', line: 'A harness drives the editor.'},
      {word: 'harnesses', line: 'Two harnesses drive the editor.'},
      {word: 'acceptance suite', line: 'The acceptance suite covers it.'},
      {word: 'acceptance suites', line: 'Both acceptance suites cover it.'},
      {word: 'conformance', line: 'Checked for conformance.'},
      {word: 'test run', line: 'Each test run starts a host.'},
      {word: 'test runs', line: 'The test runs start a host.'},
      {word: 'hosted runner', line: 'It ran on a hosted runner.'},
      {word: 'hosted runners', line: 'It ran on hosted runners.'},
      {word: 'test machine', line: 'It ran on a test machine.'},
      {word: 'test machines', line: 'It ran on the test machines.'},
    ];
    const HEADINGS = [
      '## Tested platforms',
      '### Test coverage',
      '#### How we test it',
      '### How it was tested',
    ];

    for (const file of ['README.md', 'CHANGELOG.md']) {
      for (const {word, line} of WORDS) {
        it(`'${word}' in packages/remote-x/${file} fails, naming the file, the line and the word`, () => {
          workspace.write(
            `packages/remote-x/${file}`,
            `# remote-x\n\n${line}\n`,
          );
          deepStrictEqual(findings(), [
            `packages/remote-x/${file}:3: '${word}'`,
          ]);
        });
      }

      for (const heading of HEADINGS) {
        it(`the heading '${heading}' in packages/remote-x/${file} fails, naming the file, the line and the heading`, () => {
          workspace.write(
            `packages/remote-x/${file}`,
            `# remote-x\n\n${heading}\n\nWindows, macOS and Linux.\n`,
          );
          deepStrictEqual(findings(), [
            `packages/remote-x/${file}:3: '${heading}'`,
          ]);
        });
      }
    }

    it('finds a word whatever its case, and a word that wraps over a line end at the line where it starts', () => {
      workspace.write(
        'packages/remote-x/README.md',
        '# remote-x\n\nConformance and a\nHosted\nRunner.\n',
      );
      deepStrictEqual(findings(), [
        "packages/remote-x/README.md:3: 'Conformance'",
        "packages/remote-x/README.md:4: 'Hosted Runner'",
      ]);
    });

    it('reports the findings of a file in the order they appear, a localised README among the texts', () => {
      workspace.write(
        'packages/remote-x/README.de.md',
        '# remote-x\n\nKein test machine.\n\n## Tested\n\nKein harness.\n',
      );
      deepStrictEqual(findings(), [
        "packages/remote-x/README.de.md:3: 'test machine'",
        "packages/remote-x/README.de.md:5: '## Tested'",
        "packages/remote-x/README.de.md:7: 'harness'",
      ]);
    });

    it('checkPublicSurface reports the findings with the rest', () => {
      workspace.write(
        'packages/remote-x/CHANGELOG.md',
        '# Changelog\n\n## 0.1.0\n\n- Conformance.\n',
      );
      deepStrictEqual(checkPublicSurface(workspace.root), [
        "packages/remote-x/CHANGELOG.md:5: 'Conformance' is a word of the testing; the marketplace page and its Changelog tab describe the product",
      ]);
    });

    it('passes the word tested in a line that is no heading, and a heading about something else', () => {
      workspace.write(
        'packages/remote-x/README.md',
        '# remote-x\n\n## Requirements\n\nTested with OpenSSH 9 and later.\n',
      );
      deepStrictEqual(findings(), []);
    });

    it('leaves the other files of an extension, its documentation, and the texts of a library and a service alone', () => {
      const text =
        '# Tested\n\nThe harness, conformance and the test machines.\n';
      workspace.write('packages/remote-x/package.nls.json', {
        description: 'The harness, conformance and the test machines.',
      });
      workspace.write('packages/remote-x/NOTES.md', text);
      workspace.write('docs/remote-x/connect.md', text);
      workspace.writeManifest('lib-x');
      workspace.write('packages/lib-x/README.md', text);
      workspace.write('packages/lib-x/CHANGELOG.md', text);
      workspace.write('packages/tunnel-relay/README.md', text);
      deepStrictEqual(
        {
          texts: marketplaceTexts(workspace.root),
          problems: checkPublicSurface(workspace.root),
        },
        {texts: [], problems: []},
      );
    });

    it('reads every README and CHANGELOG of the repository’s extensions', () => {
      const expected = EXTENSION_FOLDERS.flatMap(folder =>
        ['CHANGELOG.md', 'README.md']
          .map(name => path.join('packages', folder, name))
          .filter(file => existsSync(path.join(REPOSITORY_ROOT, file))),
      );
      deepStrictEqual(
        marketplaceTexts(REPOSITORY_ROOT).sort(),
        expected.sort(),
      );
    });

    it('the repository’s extensions carry no heading about testing and no word of the testing in their README and CHANGELOG', () => {
      deepStrictEqual(marketplaceTestWording(REPOSITORY_ROOT), []);
    });
  });

  describe('F-3907: no chat or language-model use in remote-ssh or lib-ssh', () => {
    const SOURCE_FORMS = [
      'vscode.chat',
      'vscode.lm',
      'chat.createChatParticipant',
      'lm.selectChatModels',
    ];

    for (const form of SOURCE_FORMS) {
      it(`F-2606.AC-26: source text of remote-ssh using ${form} fails, naming the file, the line and the form`, () => {
        workspace.write(
          'packages/remote-ssh/src/usage.ts',
          `export const x = 1;\nexport const api = ${form};\n`,
        );
        deepStrictEqual(chatUsages(workspace.root), [
          `packages/remote-ssh/src/usage.ts:2: '${form}' (F-3907: no chat or language-model use)`,
        ]);
      });
    }

    it('F-2606.AC-26: source text of lib-ssh using vscode.lm fails too', () => {
      workspace.write(
        'packages/lib-ssh/src/usage.ts',
        'export const models = vscode.lm;\n',
      );
      deepStrictEqual(chatUsages(workspace.root), [
        "packages/lib-ssh/src/usage.ts:1: 'vscode.lm' (F-3907: no chat or language-model use)",
      ]);
    });

    const DEPENDENCY_FORMS = [
      '@vscode/prompt-tsx',
      '@vscode/chat-extension-utils',
      'openai',
      '@azure/openai',
      '@anthropic-ai/sdk',
      'ai',
      'langchain',
      '@langchain/core',
      '@ai-sdk/openai',
    ];

    for (const name of DEPENDENCY_FORMS) {
      it(`F-2606.AC-26: a dependency named ${name} fails, naming the manifest and the line`, () => {
        workspace.write(
          'packages/remote-ssh/package.json',
          JSON.stringify({dependencies: {[name]: '1.0.0'}}),
        );
        deepStrictEqual(chatUsages(workspace.root), [
          `packages/remote-ssh/package.json:1: '${name}' (F-3907: no chat or language-model use)`,
        ]);
      });
    }

    it('F-2606.AC-26: a dependency of another package is not a finding', () => {
      workspace.write(
        'packages/remote-x/package.json',
        JSON.stringify({dependencies: {openai: '1.0.0'}}),
      );
      deepStrictEqual(chatUsages(workspace.root), []);
    });

    it('F-2606.AC-26: the repository’s remote-ssh and lib-ssh hold no chat or language-model use', () => {
      deepStrictEqual(chatUsages(REPOSITORY_ROOT), []);
    });
  });
});
