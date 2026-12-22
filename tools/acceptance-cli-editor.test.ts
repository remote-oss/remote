import {deepStrictEqual, throws} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  CLI_EDITOR_FOLDER,
  CLI_TEMPLATE_PATH,
  cliSourceEditorOf,
  commitOfEditor,
  FIXTURE_LICENCE_LINES,
  FIXTURE_LICENCE_PATH,
  fixtureTermsProblem,
  LICENCE_EDITOR_FOLDER,
  licenceUrlProblem,
  productFileOf,
  applicationNameOf,
  standInNameProblem,
  STAND_IN_CLI_NAME,
  STAND_IN_CLI_SCRIPT,
  STAND_IN_CLI_TRACE,
  withCliTemplate,
} from './acceptance-cli-editor.ts';
import {type CommandResult, runCommand} from './command-runner.ts';

const TEMPLATE = `http://downloads:8080${CLI_TEMPLATE_PATH}`;

/** The product of the stand-in editor. */
const PRODUCT = {applicationName: 'codium-insiders', quality: 'insider'};

describe('the CLI-source editor', () => {
  let base = '';
  let executable = '';
  let runFolder = '';

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'cli-editor-'));
    executable = path.join(base, 'editor', 'codium-insiders');
    runFolder = path.join(base, 'run');
    mkdirSync(path.dirname(productFileOf(executable)), {recursive: true});
    mkdirSync(runFolder);
    writeFileSync(executable, 'editor');
    writeFileSync(productFileOf(executable), JSON.stringify(PRODUCT));
  });

  afterEach(() => {
    rmSync(base, {recursive: true, force: true});
  });

  /** The copy's product, the editor's own, and whether the copy's executable is a link to the editor's. */
  function outcomeOf(copy: string): unknown[] {
    return [
      copy,
      JSON.parse(readFileSync(productFileOf(copy), 'utf8')),
      JSON.parse(readFileSync(productFileOf(executable), 'utf8')),
      statSync(copy).ino === statSync(executable).ino,
    ];
  }

  it('tooling-111, #2735: the template is the download host’s /cli/ path, with only the os, the arch and the commit left', () => {
    deepStrictEqual(
      CLI_TEMPLATE_PATH,
      '/cli/${os}-${arch}/${commit}/cli-${os}-${arch}.tar.gz',
    );
  });

  it('#3120: the product file is below resources/app beside the executable on Linux and Windows, and below Contents/Resources/app of the bundle on macOS', () => {
    deepStrictEqual(
      [
        productFileOf('/editor/codium', 'linux'),
        productFileOf('/editor/codium', 'win32'),
        productFileOf('/App.app/Contents/MacOS/Codium', 'darwin'),
      ],
      [
        path.join('/editor', 'resources', 'app', 'product.json'),
        path.join('/editor', 'resources', 'app', 'product.json'),
        path.join('/App.app', 'Contents', 'Resources', 'app', 'product.json'),
      ],
    );
  });

  it('#3120: with no platform given, the product file is found by the layout of the platform the process runs on', () => {
    const executable = '/App.app/Contents/MacOS/Codium';
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const found: string[] = [];
    try {
      for (const named of ['darwin', 'linux', 'win32']) {
        Object.defineProperty(process, 'platform', {value: named});
        found.push(productFileOf(executable));
      }
    } finally {
      if (platform !== undefined) {
        Object.defineProperty(process, 'platform', platform);
      }
    }
    deepStrictEqual(found, [
      path.join('/App.app', 'Contents', 'Resources', 'app', 'product.json'),
      path.join(
        '/App.app',
        'Contents',
        'MacOS',
        'resources',
        'app',
        'product.json',
      ),
      path.join(
        '/App.app',
        'Contents',
        'MacOS',
        'resources',
        'app',
        'product.json',
      ),
    ]);
  });

  it('#2735: the commit of an editor is its product’s, and none when the product has none, names an empty one or is not there', () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';
    const outcomes: unknown[] = [];
    for (const product of [{commit}, {commit: ''}, {}]) {
      writeFileSync(productFileOf(executable), JSON.stringify(product));
      outcomes.push(commitOfEditor(executable));
    }
    writeFileSync(productFileOf(executable), 'not json');
    outcomes.push(commitOfEditor(executable));
    outcomes.push(commitOfEditor(path.join(base, 'elsewhere', 'codium')));
    deepStrictEqual(outcomes, [
      commit,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('#2735: the stand-in CLI is a script that writes the path it was run as to its trace on the host and fails', () => {
    deepStrictEqual(
      [STAND_IN_CLI_TRACE, STAND_IN_CLI_SCRIPT.split('\n')],
      [
        '/tmp/stand-in-cli-ran',
        [
          '#!/bin/sh',
          '# the stand-in CLI of the acceptance run',
          'echo "$0" > /tmp/stand-in-cli-ran',
          'exit 1',
          '',
        ],
      ],
    );
  });

  it('#2735: the stand-in CLI’s file is named by the product’s applicationName, and an editor whose product names another is a problem', () => {
    const outcomes: unknown[] = [];
    for (const product of [
      {applicationName: STAND_IN_CLI_NAME},
      {applicationName: 'code-insiders'},
      {},
    ]) {
      writeFileSync(productFileOf(executable), JSON.stringify(product));
      outcomes.push([
        applicationNameOf(executable),
        standInNameProblem(executable),
      ]);
    }
    deepStrictEqual(outcomes, [
      [STAND_IN_CLI_NAME, undefined],
      [
        'code-insiders',
        `the editor's applicationName is code-insiders, and the stand-in CLI's file is named ${STAND_IN_CLI_NAME}: the install unpacks the CLI by the product's name`,
      ],
      [undefined, undefined],
    ]);
  });

  it('tooling-111: the product gains the template and keeps every other field, a template it had replaced', () => {
    deepStrictEqual(
      [
        JSON.parse(withCliTemplate(JSON.stringify(PRODUCT), TEMPLATE)),
        JSON.parse(
          withCliTemplate(
            JSON.stringify({...PRODUCT, cliDownloadUrlTemplate: 'old'}),
            TEMPLATE,
          ),
        ),
      ],
      [
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
      ],
    );
  });

  it('tooling-111: the copy is linked into the run’s folder, and only its product.json, written anew, names the template', () => {
    deepStrictEqual(
      outcomeOf(cliSourceEditorOf(runCommand, executable, runFolder, TEMPLATE)),
      [
        path.join(runFolder, CLI_EDITOR_FOLDER, 'codium-insiders'),
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
        PRODUCT,
        true,
      ],
    );
  });

  const LICENCE = {
    lines: FIXTURE_LICENCE_LINES,
    url: `http://127.0.0.1:8080${FIXTURE_LICENCE_PATH}`,
  };

  it('#3902 AC-23: the licence copy’s product lists the run’s own licence lines and their terms on the download host beside the template, and a copy without a licence lists none', () => {
    deepStrictEqual(
      [
        JSON.parse(withCliTemplate(JSON.stringify(PRODUCT), TEMPLATE, LICENCE)),
        JSON.parse(withCliTemplate(JSON.stringify(PRODUCT), TEMPLATE)),
      ],
      [
        {
          ...PRODUCT,
          cliDownloadUrlTemplate: TEMPLATE,
          serverLicense: FIXTURE_LICENCE_LINES,
          serverLicenseUrl: LICENCE.url,
        },
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
      ],
    );
  });

  it('#3902 AC-23: the licence copy is made in a folder of its own, beside the CLI-source copy, which stays without a licence', () => {
    const cliCopy = cliSourceEditorOf(
      runCommand,
      executable,
      runFolder,
      TEMPLATE,
    );
    const licenceCopy = cliSourceEditorOf(
      runCommand,
      executable,
      runFolder,
      TEMPLATE,
      LICENCE,
    );
    deepStrictEqual(
      [
        licenceCopy,
        JSON.parse(readFileSync(productFileOf(licenceCopy), 'utf8')),
        JSON.parse(readFileSync(productFileOf(cliCopy), 'utf8')),
        JSON.parse(readFileSync(productFileOf(executable), 'utf8')),
      ],
      [
        path.join(runFolder, LICENCE_EDITOR_FOLDER, 'codium-insiders'),
        {
          ...PRODUCT,
          cliDownloadUrlTemplate: TEMPLATE,
          serverLicense: FIXTURE_LICENCE_LINES,
          serverLicenseUrl: LICENCE.url,
        },
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
        PRODUCT,
      ],
    );
  });

  it('#3902 AC-23: terms on another host or port than the download host’s are a problem, and the host’s own are none', () => {
    deepStrictEqual(
      [
        licenceUrlProblem(LICENCE.url, 'http://127.0.0.1:8080'),
        licenceUrlProblem(
          'https://update.code.visualstudio.com/terms',
          'http://127.0.0.1:8080',
        ),
        licenceUrlProblem(
          'http://127.0.0.1:9090/licence/terms',
          'http://127.0.0.1:8080',
        ),
        licenceUrlProblem('not an address', 'http://127.0.0.1:8080'),
      ],
      [
        undefined,
        'the licence terms https://update.code.visualstudio.com/terms are not on the download host http://127.0.0.1:8080',
        'the licence terms http://127.0.0.1:9090/licence/terms are not on the download host http://127.0.0.1:8080',
        'the licence terms not an address or the download host http://127.0.0.1:8080 is no address',
      ],
    );
  });

  it('#3902 AC-23: a dialog is the fixture’s only when it names the run’s own terms page and no other address', () => {
    const base = 'http://127.0.0.1:8080';
    const own = `${base}${FIXTURE_LICENCE_PATH}`;
    function named(text: string): string | undefined {
      return fixtureTermsProblem(text, base);
    }
    deepStrictEqual(
      [
        named(`Read them at ${own} before you continue.`),
        named(`Read them at ${own}.`),
        named('Read them at https://update.code.visualstudio.com/license.'),
        named(`Read them at ${own} and https://example.invalid/terms.`),
        named('Read the terms.'),
        named(`Read them at ${base}/licence/terms-other.`),
      ],
      [
        undefined,
        undefined,
        `the licence dialog names https://update.code.visualstudio.com/license, not only the run's own terms ${own}`,
        `the licence dialog names ${own}, https://example.invalid/terms, not only the run's own terms ${own}`,
        `the licence dialog names no address, not only the run's own terms ${own}`,
        `the licence dialog names ${base}/licence/terms-other, not only the run's own terms ${own}`,
      ],
    );
  });

  it('tooling-111: where a link can’t be made the folder is copied, and an earlier copy is replaced', () => {
    mkdirSync(path.join(runFolder, CLI_EDITOR_FOLDER, 'stale'), {
      recursive: true,
    });
    const asked: string[] = [];
    function noLinks(
      program: string,
      programArguments: readonly string[],
    ): CommandResult {
      asked.push(programArguments[0] ?? '');
      return programArguments[0] === '-al'
        ? {status: 1, stdout: '', stderr: 'Invalid cross-device link'}
        : runCommand(program, programArguments);
    }
    const copy = cliSourceEditorOf(noLinks, executable, runFolder, TEMPLATE);
    deepStrictEqual(
      [
        ...outcomeOf(copy),
        asked,
        existsSync(path.join(runFolder, CLI_EDITOR_FOLDER, 'stale')),
      ],
      [
        path.join(runFolder, CLI_EDITOR_FOLDER, 'codium-insiders'),
        {...PRODUCT, cliDownloadUrlTemplate: TEMPLATE},
        PRODUCT,
        false,
        ['-al', '-a'],
        false,
      ],
    );
  });

  it('tooling-111: a copy that fails both ways fails the run with the copy’s error', () => {
    function failing(): CommandResult {
      return {status: 1, stdout: '', stderr: 'No space left on device'};
    }
    throws(
      () => cliSourceEditorOf(failing, executable, runFolder, TEMPLATE),
      /cp -a .* failed \(1\): No space left on device/,
    );
  });
});
