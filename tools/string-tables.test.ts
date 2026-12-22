import {deepStrictEqual} from 'node:assert';
import {rmSync} from 'node:fs';
import path from 'node:path';
import {packageFolders, REPOSITORY_ROOT} from './repository.ts';
import {checkStringTables, type TranslatedFiles} from './string-tables.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

const LOCALES = [
  'cs',
  'de',
  'es',
  'fr',
  'hu',
  'it',
  'ja',
  'ko',
  'pl',
  'pt-br',
  'ru',
  'tr',
  'zh-cn',
  'zh-tw',
];

describe('string-tables', () => {
  let workspace: TemporaryWorkspace;

  function write(file: string, content: unknown): void {
    workspace.write(`packages/remote-x/${file}`, content);
  }

  function remove(file: string): void {
    rmSync(path.join(workspace.root, 'packages/remote-x', file), {
      recursive: true,
    });
  }

  function problems(): string[] {
    return checkStringTables(workspace.root, 'remote-x');
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('string-tables');
    workspace.writeManifest('remote-x', {
      description: '%description%',
      displayName: 'Name',
    });
    write('package.nls.json', {description: 'Edits files'});
    write('l10n/bundle.l10n.json', {Label: 'Label', Text: 'Text'});
    for (const locale of LOCALES) {
      write(`package.nls.${locale}.json`, {description: 'Bearbeitet Dateien'});
      write(`l10n/bundle.l10n.${locale}.json`, {
        Label: 'Etikett',
        Text: 'Text',
      });
    }
  });

  afterEach(() => {
    workspace.remove();
  });

  it('passes complete tables', () => {
    deepStrictEqual(problems(), []);
  });

  it('passes a package without an l10n folder', () => {
    remove('l10n');
    deepStrictEqual(problems(), []);
  });

  it('passes a package without string tables', () => {
    workspace.writeManifest('remote-y');
    deepStrictEqual(checkStringTables(workspace.root, 'remote-y'), []);
  });

  it('reports a manifest placeholder without a text', () => {
    workspace.writeManifest('remote-x', {
      description: '%description%',
      title: '%title%',
    });
    deepStrictEqual(problems(), [
      "packages/remote-x/package.json: '%title%' is not in package.nls.json",
    ]);
  });

  it('reports placeholders when package.nls.json is missing', () => {
    remove('package.nls.json');
    deepStrictEqual(problems(), [
      "packages/remote-x/package.json: '%description%' has no package.nls.json",
    ]);
  });

  it('reports a missing locale file, a missing key, an extra key and an empty text', () => {
    remove('package.nls.cs.json');
    write('package.nls.de.json', {other: 'x'});
    write('package.nls.fr.json', {description: ' '});
    deepStrictEqual(problems(), [
      'packages/remote-x/package.nls.cs.json: missing',
      "packages/remote-x/package.nls.de.json: missing key 'description'",
      "packages/remote-x/package.nls.de.json: extra key 'other'",
      "packages/remote-x/package.nls.fr.json: key 'description' has no text",
    ]);
  });

  it('reports a missing locale file of the declared locales', () => {
    workspace.write('packages/remote-x/identifiers.json', {
      source: 'x#1',
      standsDownFor: 'ms.x',
      locales: LOCALES,
    });
    remove('package.nls.cs.json');
    deepStrictEqual(problems(), [
      'packages/remote-x/package.nls.cs.json: missing',
    ]);
  });

  it('reports a table of a locale the package does not declare', () => {
    workspace.write('packages/remote-x/identifiers.json', {
      source: 'x#1',
      standsDownFor: 'ms.x',
      locales: LOCALES.filter(locale => locale !== 'hu'),
    });
    deepStrictEqual(problems(), [
      "packages/remote-x/l10n/bundle.l10n.hu.json: not a bundle of the package's locales",
      "packages/remote-x/package.nls.hu.json: not a table of the package's locales",
    ]);
  });

  it('reports bundles that differ, a missing bundle and a stray file', () => {
    workspace.write('packages/remote-x/identifiers.json', {
      source: 'x#1',
      standsDownFor: 'ms.x',
      locales: LOCALES,
    });
    remove('l10n/bundle.l10n.ja.json');
    write('l10n/bundle.l10n.ko.json', {Label: 'x'});
    write('l10n/notes.json', {});
    deepStrictEqual(problems(), [
      'packages/remote-x/l10n/bundle.l10n.ja.json: missing',
      "packages/remote-x/l10n/bundle.l10n.ko.json: missing key 'Text'",
      "packages/remote-x/l10n/notes.json: not a bundle of the package's locales",
    ]);
  });

  it('checks every bundle against the default bundle when the package ships one', () => {
    write('l10n/bundle.l10n.json', {
      Label: 'Label',
      Text: 'Text',
      More: 'More',
    });
    deepStrictEqual(
      problems(),
      LOCALES.map(
        locale =>
          `packages/remote-x/l10n/bundle.l10n.${locale}.json: missing key 'More'`,
      ),
    );
  });

  it('reports an empty text in the default bundle', () => {
    write('l10n/bundle.l10n.json', {Label: '', Text: 'Text'});
    deepStrictEqual(problems(), [
      "packages/remote-x/l10n/bundle.l10n.json: key 'Label' has no text",
    ]);
  });

  it('reports a default bundle that is not JSON and checks no bundle against it', () => {
    write('l10n/bundle.l10n.json', '{');
    deepStrictEqual(unreadableFiles(), [
      'packages/remote-x/l10n/bundle.l10n.json',
    ]);
  });

  it('reports an empty text in the source table', () => {
    write('package.nls.json', {description: ''});
    deepStrictEqual(problems(), [
      "packages/remote-x/package.nls.json: key 'description' has no text",
    ]);
  });

  it('accepts an entry in the object form, its message the text', () => {
    write('package.nls.json', {
      description: {message: 'Edits files'},
    });
    deepStrictEqual(problems(), []);
  });

  it('reports an object-form entry whose message is empty', () => {
    write('package.nls.json', {description: {message: ''}});
    deepStrictEqual(problems(), [
      "packages/remote-x/package.nls.json: key 'description' has no text",
    ]);
  });

  it('reports an object-form entry that has no message', () => {
    write('package.nls.json', {
      description: {comment: ['a comment without a message']},
    });
    deepStrictEqual(problems(), [
      "packages/remote-x/package.nls.json: key 'description' has no text",
    ]);
  });

  function unreadableFiles(): string[] {
    return problems().map(problem =>
      problem.replace(/: cannot be read: .*/, ''),
    );
  }

  it('reports a source table that is not JSON', () => {
    write('package.nls.json', '{');
    deepStrictEqual(unreadableFiles(), ['packages/remote-x/package.nls.json']);
  });

  it('reports a translated table and a bundle that are not JSON objects', () => {
    write('package.nls.it.json', '{');
    write('l10n/bundle.l10n.it.json', '[]');
    deepStrictEqual(unreadableFiles(), [
      'packages/remote-x/l10n/bundle.l10n.it.json',
      'packages/remote-x/package.nls.it.json',
    ]);
  });

  describe('the strings the code translates', () => {
    beforeEach(() => {
      write('l10n/bundle.l10n.json', {Label: 'Label', Text: 'Text'});
      // The package's own code translates both keys, so a row sees only the problem it sets up.
      write(
        'src/base.ts',
        "export const BASE_TEMPLATES = {label: 'Label', text: 'Text'} as const;\n",
      );
    });

    function source(file: string, text: string): void {
      write(file, text);
    }

    it('reports a templates value that is not a key of the bundle, with its file and line', () => {
      source(
        'src/texts.ts',
        "export const FOO_TEMPLATES = {\n  label: 'Label',\n  other: 'Missing',\n} as const;\n",
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/texts.ts:3: "Missing" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('reports a literal given to l10n.t that is not a key', () => {
      source('src/extension.ts', "vscode.l10n.t('Missing');\n");
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:1: "Missing" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('reports a same-file constant given to a same-file translate that is not a key', () => {
      source(
        'src/extension.ts',
        "const WARNING = 'w';\nfunction translate(text: string): string {\n  return text;\n}\ntranslate(WARNING);\n",
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:5: "w" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('reports a same-file constant given to l10n.t that is not a key', () => {
      source('src/extension.ts', "const WARNING = 'w';\nl10n.t(WARNING);\n");
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:2: "w" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('counts a constant the file imports from another file of the package, by its relative import', () => {
      write('src/strings.ts', "export const WARNING = 'w';\n");
      source(
        'src/extension.ts',
        "import {WARNING} from './strings.ts';\nl10n.t(WARNING);\n",
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:2: "w" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('passes a key only a constant imported from another file of the package translates', () => {
      remove('src/base.ts');
      write('l10n/bundle.l10n.json', {Text: 'Text'});
      write('src/strings.ts', "export const TEXT = 'Text';\n");
      source(
        'src/extension.ts',
        "import {TEXT} from './strings.ts';\nl10n.t(TEXT);\n",
      );
      for (const locale of LOCALES) {
        write(`l10n/bundle.l10n.${locale}.json`, {Text: 'Text'});
      }
      deepStrictEqual(problems(), []);
    });

    it('counts a string given to a translate that is a parameter of the calling function', () => {
      source(
        'src/extension.ts',
        "function show(translate: (text: string) => string): string {\n  return translate('Missing');\n}\n",
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:2: "Missing" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('counts a string given to a translate the file declares for the calling function', () => {
      source(
        'src/extension.ts',
        "function show(): string {\n  function translate(text: string): string {\n    return l10n.t(text);\n  }\n  return translate('Missing');\n}\n",
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:5: "Missing" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('counts no constant the imported file does not hold, and none from a package specifier', () => {
      write('src/strings.ts', "export const OTHER = 'w';\n");
      source(
        'src/extension.ts',
        "import {WARNING} from './strings.ts';\nimport {OTHER} from 'lib-x';\nl10n.t(WARNING);\nl10n.t(OTHER);\n",
      );
      deepStrictEqual(problems(), []);
    });

    it('reports the template given to filled that is not a key', () => {
      source('src/texts.ts', "filled(translate, 'y {0}', []);\n");
      deepStrictEqual(problems(), [
        'packages/remote-x/src/texts.ts:1: "y {0}" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('passes when every translated string is a key', () => {
      source(
        'src/texts.ts',
        "export const FOO_TEMPLATES = {label: 'Label'} as const;\nl10n.t('Text');\n",
      );
      deepStrictEqual(problems(), []);
    });

    it('ignores the strings of a test file, a fixture and a test double', () => {
      source('src/texts.test.ts', "l10n.t('Missing');\n");
      source('src/texts.fixture.ts', "l10n.t('Missing');\n");
      source('src/testing/fake.ts', "l10n.t('Missing');\n");
      deepStrictEqual(problems(), []);
    });

    it('ignores a call of translate when the file declares no such function, and a call of another name', () => {
      source(
        'src/texts.ts',
        "translate('Missing');\nother.t('Missing');\nl10n.u('Missing');\n",
      );
      deepStrictEqual(problems(), []);
    });

    it('ignores a constant that is not a string and an argument that is neither a literal nor a constant', () => {
      source(
        'src/texts.ts',
        "const COUNT = 3;\nconst name = 'x';\nl10n.t(COUNT);\nl10n.t(name + 'y');\nl10n.t(name);\n",
      );
      deepStrictEqual(problems().length, 1);
    });

    it('reads the templates of a table wrapped in satisfies, parentheses and a template literal', () => {
      source(
        'src/texts.ts',
        'export const A_TEMPLATES = ({one: `Missing one`, two: 3, ...rest} satisfies object);\n',
      );
      deepStrictEqual(problems(), [
        'packages/remote-x/src/texts.ts:1: "Missing one" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });

    it('reports a bundle folder without a default bundle, and reads no source against it', () => {
      remove('l10n/bundle.l10n.json');
      source('src/extension.ts', "l10n.t('Missing');\n");
      deepStrictEqual(problems(), [
        'packages/remote-x/l10n/bundle.l10n.json: missing',
      ]);
    });

    it('passes a package with a default bundle and no src folder', () => {
      remove('src');
      deepStrictEqual(problems(), []);
    });

    /** Writes the library `folder` with its dependencies and one source file that translates `texts`. */
    function library(
      folder: string,
      dependencies: readonly string[],
      texts: readonly string[],
    ): void {
      workspace.writeManifest(folder, {
        dependencies: Object.fromEntries(
          dependencies.map(name => [name, 'workspace:*']),
        ),
      });
      workspace.write(
        `packages/${folder}/src/texts.ts`,
        `${texts.map(text => `l10n.t(${JSON.stringify(text)});`).join('\n')}\n`,
      );
    }

    /** Makes the package depend on `names`. */
    function dependOn(...names: string[]): void {
      workspace.writeManifest('remote-x', {
        description: '%description%',
        displayName: 'Name',
        dependencies: Object.fromEntries(
          names.map(name => [name, 'workspace:*']),
        ),
      });
    }

    const NEVER_TRANSLATED = [
      'packages/remote-x/l10n/bundle.l10n.json: "Text" is never translated',
    ];

    it('reports a key of the default bundle that no source translates', () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      deepStrictEqual(problems(), NEVER_TRANSLATED);
    });

    it('passes a key only a direct dependency library translates', () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      library('lib-a', [], ['Text']);
      dependOn('lib-a');
      deepStrictEqual(problems(), []);
    });

    it('passes a key only a library reached through another library translates', () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      library('lib-a', ['lib-b'], []);
      library('lib-b', [], ['Text']);
      dependOn('lib-a');
      deepStrictEqual(problems(), []);
    });

    it('reports a key only a library outside the closure translates', () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      library('lib-a', [], []);
      library('lib-c', [], ['Text']);
      dependOn('lib-a');
      deepStrictEqual(problems(), NEVER_TRANSLATED);
    });

    it("#4392: checks that share their parsed files take a library's strings from them, and don't read its file again", () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      library('lib-a', [], ['Text']);
      dependOn('lib-a');
      const parsed: TranslatedFiles = new Map();
      checkStringTables(workspace.root, 'remote-x', parsed);
      library('lib-a', [], []);
      deepStrictEqual(
        checkStringTables(workspace.root, 'remote-x', parsed),
        [],
      );
    });

    it('does not take a dependency that is no workspace package for a library', () => {
      remove('src/base.ts');
      source('src/texts.ts', "l10n.t('Label');\n");
      dependOn('left-pad');
      deepStrictEqual(problems(), NEVER_TRANSLATED);
    });

    it('reports a string the package translates and its bundle lacks, and not one only a library translates', () => {
      library('lib-a', [], ['Only the library']);
      dependOn('lib-a');
      source('src/extension.ts', "l10n.t('Missing');\n");
      deepStrictEqual(problems(), [
        'packages/remote-x/src/extension.ts:1: "Missing" is translated but not a key of l10n/bundle.l10n.json',
      ]);
    });
  });

  it('#680: the packages of the repository translate nothing their bundle lacks, and their bundles hold nothing no code translates', function () {
    // It parses every package's sources, so its cost grows with the repository: 1.0 s alone and 4.4 s under the
    // coverage step's c8, against mocha's 10 s (#4392).
    this.timeout(30_000);
    const parsed: TranslatedFiles = new Map();
    deepStrictEqual(
      packageFolders(REPOSITORY_ROOT).flatMap(folder =>
        checkStringTables(REPOSITORY_ROOT, folder, parsed),
      ),
      [],
    );
  });
});
