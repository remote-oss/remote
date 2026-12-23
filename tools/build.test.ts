import {deepStrictEqual, match, rejects} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {buildPackages, COPIED_FILES, SHIPPED_SERVICES} from './build.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('build', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('build');
    workspace.writeManifest('remote-a');
    workspace.writeManifest('remote-b');
    workspace.write(
      'packages/remote-a/src/extension.ts',
      "import * as vscode from 'vscode';\nexport function activate(): void {\n  void vscode.window;\n}\n",
    );
  });

  afterEach(() => {
    workspace.remove();
  });

  it('bundles every package with an entry point and skips the others', async () => {
    deepStrictEqual(await buildPackages(workspace.root, []), [
      'remote-a: dist/extension.js',
      'remote-b: no src/extension.ts, skipped',
    ]);
  });

  it('keeps vscode external in the bundle', async () => {
    await buildPackages(workspace.root, ['remote-a']);
    const bundle = readFileSync(
      path.join(workspace.root, 'packages/remote-a/dist/extension.js'),
      'utf8',
    );
    match(bundle, /require\("vscode"\)/);
  });

  it('builds only the named folders', async () => {
    deepStrictEqual(await buildPackages(workspace.root, ['remote-b']), [
      'remote-b: no src/extension.ts, skipped',
    ]);
  });

  it('rejects a package whose string tables fail', async () => {
    workspace.writeManifest('remote-b', {description: '%description%'});
    await rejects(
      buildPackages(workspace.root, ['remote-b']),
      /^Error: remote-b: /,
    );
  });

  it('rejects a folder that does not exist', async () => {
    await rejects(buildPackages(workspace.root, ['remote-typo']), {
      message: 'no package folder packages/remote-typo',
    });
  });

  it('bundles each program of a package on its own', async () => {
    workspace.write(
      'packages/remote-a/src/programs/connection-server.ts',
      'console.log(1);\n',
    );
    workspace.write(
      'packages/remote-a/src/programs/notes.md',
      'not a program\n',
    );
    deepStrictEqual(await buildPackages(workspace.root, ['remote-a']), [
      'remote-a: dist/extension.js',
      'remote-a: dist/connection-server.js',
    ]);
  });

  it('refuses a program that imports vscode', async () => {
    workspace.write(
      'packages/remote-a/src/programs/bad.ts',
      "import * as vscode from 'vscode';\nvoid vscode;\n",
    );
    await rejects(buildPackages(workspace.root, ['remote-a']));
  });

  it('F-5001.AC-15: a package with a web entry also gets the web bundle, which requires vscode', async () => {
    workspace.write(
      'packages/remote-a/src/web-extension.ts',
      "import * as vscode from 'vscode';\nexport function activate(): void {\n  void vscode.window;\n}\n",
    );
    const outcomes = await buildPackages(workspace.root, ['remote-a']);
    const bundle = readFileSync(
      path.join(workspace.root, 'packages/remote-a/dist/web/extension.js'),
      'utf8',
    );
    deepStrictEqual(
      [outcomes, bundle.includes('require("vscode")')],
      [
        ['remote-a: dist/extension.js', 'remote-a: dist/web/extension.js'],
        true,
      ],
    );
  });

  it('F-5001.AC-15: a web entry that imports a node module is refused', async () => {
    workspace.write(
      'packages/remote-a/src/web-extension.ts',
      "import {existsSync, readFileSync} from 'node:fs';\nvoid readFileSync;\n",
    );
    await rejects(buildPackages(workspace.root, ['remote-a']));
  });

  it('F-5001.AC-15: a package without a web entry gets no web bundle', async () => {
    deepStrictEqual(await buildPackages(workspace.root, ['remote-a']), [
      'remote-a: dist/extension.js',
    ]);
  });

  describe('files shipped from a dependency (card containers-04)', () => {
    const SHIPPED = {
      'remote-a': {
        from: 'fake-dependency',
        files: ['a.txt', 'sub/b.bin'],
        into: 'dist/copied',
      },
    };

    beforeEach(() => {
      workspace.write(
        'packages/remote-a/node_modules/fake-dependency/package.json',
        '{"name": "fake-dependency", "version": "1.0.0"}',
      );
      workspace.write(
        'packages/remote-a/node_modules/fake-dependency/a.txt',
        'text\r\nwith ends\n',
      );
      workspace.write(
        'packages/remote-a/node_modules/fake-dependency/sub/b.bin',
        '\u0000\u00ff bytes',
      );
    });

    it('C3: the files of the dependency are copied byte for byte under the target, keeping their paths', async () => {
      await buildPackages(workspace.root, ['remote-a'], SHIPPED);
      deepStrictEqual(
        ['a.txt', 'sub/b.bin'].map(file =>
          readFileSync(
            path.join(workspace.root, 'packages/remote-a/dist/copied', file),
          ).equals(
            readFileSync(
              path.join(
                workspace.root,
                'packages/remote-a/node_modules/fake-dependency',
                file,
              ),
            ),
          ),
        ),
        [true, true],
      );
    });

    it('C3: the outcome names the folder of the copied files', async () => {
      deepStrictEqual(
        await buildPackages(workspace.root, ['remote-a'], SHIPPED),
        ['remote-a: dist/extension.js', 'remote-a: dist/copied'],
      );
    });

    it('C3: a missing source file fails the build, naming it', async () => {
      await rejects(
        buildPackages(workspace.root, ['remote-a'], {
          'remote-a': {...SHIPPED['remote-a'], files: ['missing.txt']},
        }),
        /remote-a: fake-dependency has no file missing\.txt/,
      );
    });

    it('C3: a package without an entry copies nothing', async () => {
      await buildPackages(workspace.root, ['remote-a'], {});
      deepStrictEqual(
        existsSync(path.join(workspace.root, 'packages/remote-a/dist/copied')),
        false,
      );
    });

    it('C3: the real entry ships the five files of the dev container CLI to dist/devcontainers-cli', () => {
      const shipped = Object.fromEntries(
        Object.entries(COPIED_FILES['remote-containers'] ?? {}).filter(
          ([key]) => key !== 'hashes',
        ),
      );
      deepStrictEqual(shipped, {
        from: '@devcontainers/cli',
        files: [
          'devcontainer.js',
          'dist/spec-node/devContainersSpecCLI.js',
          'scripts/updateUID.Dockerfile',
          'LICENSE.txt',
          'ThirdPartyNotices.txt',
        ],
        into: 'dist/devcontainers-cli',
      });
    });

    it('C3: the hashes of the real entry cover the preload and the shutdown helper with its launcher, each as built in dist', () => {
      const hashes = COPIED_FILES['remote-containers']?.hashes;
      deepStrictEqual(
        [hashes?.into, Object.keys(hashes?.built ?? {}).sort()],
        [
          'dist/cli-hashes.json',
          ['cli-preload.js', 'helper-launcher.js', 'shutdown-helper.js'],
        ],
      );
    });

    /** The sha256 of `data`, in hexadecimal. */
    function sha256(data: string | Buffer): string {
      return createHash('sha256').update(data).digest('hex');
    }

    /** What ships with the list of hashes: the shipped files and one built file. */
    const HASHED = {
      'remote-a': {
        ...SHIPPED['remote-a'],
        hashes: {
          into: 'dist/hashes.json',
          built: {'extra.js': 'dist/extra.js'},
        },
      },
    };

    it('a built file that is to be listed with the hashes and is missing fails the build, naming it', async () => {
      await rejects(
        buildPackages(workspace.root, ['remote-a'], HASHED),
        /remote-a: the built file dist\/extra\.js is missing/,
      );
    });

    it('the list of hashes holds the sha256 of each shipped file and of each built file that goes with them', async () => {
      workspace.write('packages/remote-a/dist/extra.js', 'built');
      await buildPackages(workspace.root, ['remote-a'], HASHED);
      deepStrictEqual(
        JSON.parse(
          readFileSync(
            path.join(workspace.root, 'packages/remote-a/dist/hashes.json'),
            'utf8',
          ),
        ),
        {
          'a.txt': sha256('text\r\nwith ends\n'),
          'sub/b.bin': sha256('\u0000\u00ff bytes'),
          'extra.js': sha256('built'),
        },
      );
    });
  });
});

describe("build: a service's program shipped in a package", () => {
  let workspace: TemporaryWorkspace;
  const SERVICES = {
    'remote-a': {
      service: 'svc',
      entry: 'src/main.ts',
      bundle: 'dist/svc.js',
      notices: 'dist/svc-notices.txt',
    },
  };

  /** A dependency of the service: its manifest, its code, and the files given. */
  function dependency(name: string, files: Readonly<Record<string, string>>) {
    const folder = `packages/svc/node_modules/${name}`;
    workspace.write(`${folder}/package.json`, {
      name,
      version: '1.2.3',
      main: 'index.js',
    });
    workspace.write(`${folder}/index.js`, 'module.exports = 1;\n');
    for (const [file, text] of Object.entries(files)) {
      workspace.write(`${folder}/${file}`, text);
    }
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('build-service');
    workspace.writeManifest('remote-a');
    workspace.writeManifest('svc');
  });

  afterEach(() => {
    workspace.remove();
  });

  it("bundles the service into the package, with each npm package's licence and notice whole beside it, before the package's own entry", async () => {
    dependency('dep-a', {LICENSE: 'MIT text a\n', NOTICE: 'notice a\n'});
    workspace.write('packages/svc/src/main.ts', "import 'dep-a';\n");
    const outcomes = await buildPackages(
      workspace.root,
      ['remote-a'],
      {},
      SERVICES,
    );
    deepStrictEqual(
      [
        outcomes,
        existsSync(path.join(workspace.root, 'packages/remote-a/dist/svc.js')),
        readFileSync(
          path.join(workspace.root, 'packages/remote-a/dist/svc-notices.txt'),
          'utf8',
        ),
      ],
      [
        [
          'remote-a: dist/svc.js, dist/svc-notices.txt',
          'remote-a: no src/extension.ts, skipped',
        ],
        true,
        'dep-a 1.2.3\n\nMIT text a\n\nnotice a\n',
      ],
    );
  });

  it('takes the kept licence text of a named package that ships none, and fails for any other package without one', async () => {
    dependency('@microsoft/dev-tunnels-ssh', {});
    workspace.write('tools/licence-texts/dev-tunnels-ssh.txt', 'kept text\n');
    workspace.write(
      'packages/svc/src/main.ts',
      "import '@microsoft/dev-tunnels-ssh';\n",
    );
    await buildPackages(workspace.root, ['remote-a'], {}, SERVICES);
    const kept = readFileSync(
      path.join(workspace.root, 'packages/remote-a/dist/svc-notices.txt'),
      'utf8',
    );
    dependency('dep-bare', {});
    workspace.write('packages/svc/src/main.ts', "import 'dep-bare';\n");
    const refused = await buildPackages(
      workspace.root,
      ['remote-a'],
      {},
      SERVICES,
    ).then(
      () => 'built',
      (error: unknown) => String(error),
    );
    deepStrictEqual(
      [
        kept,
        refused.includes(
          'packages/svc/node_modules/dep-bare: no licence file to carry',
        ),
      ],
      ['@microsoft/dev-tunnels-ssh 1.2.3\n\nkept text\n', true],
    );
  });

  it('refuses a bundle that would hold a native addon', async () => {
    dependency('node-gyp-build', {LICENSE: 'MIT\n'});
    workspace.write('packages/svc/src/main.ts', "import 'node-gyp-build';\n");
    await rejects(
      buildPackages(workspace.root, ['remote-a'], {}, SERVICES),
      /remote-a: dist\/svc\.js would hold a native addon: .*node-gyp-build/,
    );
  });

  it("ships the local proxy as remote-server's dist/proxy.js, with its notices", () => {
    deepStrictEqual(SHIPPED_SERVICES, {
      'remote-server': {
        service: 'tunnel-proxy',
        entry: 'src/main.ts',
        bundle: 'dist/proxy.js',
        notices: 'dist/proxy-notices.txt',
      },
    });
  });
});

describe("the local proxy's bundle", function () {
  this.timeout(60000);

  it('starts from the package alone, as a VSIX holds it, and stops only for the start values it lacks', async () => {
    await buildPackages(REPOSITORY_ROOT, ['remote-server']);
    const installed = new TemporaryWorkspace('proxy-bundle');
    try {
      for (const file of ['package.json', 'dist/proxy.js']) {
        installed.write(
          file,
          readFileSync(
            path.join(REPOSITORY_ROOT, 'packages/remote-server', file),
            'utf8',
          ),
        );
      }
      const started = spawnSync(
        process.execPath,
        [path.join(installed.root, 'dist/proxy.js')],
        {cwd: installed.root, encoding: 'utf8', env: {PATH: process.env.PATH}},
      );
      deepStrictEqual(
        [started.status, started.stderr],
        [
          1,
          'the local proxy stopped: REMOTE_OSS_HELPER_PARAMETERS is not set\n',
        ],
      );
    } finally {
      installed.remove();
    }
  });
});

describe('the extension bundle of Dev Containers', function () {
  this.timeout(60000);

  it('containers-07: the bundle loads in a process that has only a stand-in for vscode', async () => {
    await buildPackages(REPOSITORY_ROOT, ['remote-containers']);
    const loaded = spawnSync(
      process.execPath,
      [
        '-e',
        `const Module = require('node:module');
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? {} : load.call(this, request, ...rest);
};
require(process.argv[1]);`,
        path.join(
          REPOSITORY_ROOT,
          'packages/remote-containers/dist/extension.js',
        ),
      ],
      {encoding: 'utf8'},
    );
    deepStrictEqual([loaded.status, loaded.stderr], [0, '']);
  });
});
