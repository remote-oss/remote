import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  existsSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  RecordingChannel,
  type ScriptEnding,
} from 'lib-host/testing/recording-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {ProductProfile} from 'lib-product';
import {cacheFolders, parseResult, RESULT_BEGIN, RESULT_END} from 'lib-server';
import {
  prepareVolumeFolders,
  sharedFoldersOf,
  VOLUME_FOLDERS_SCRIPT,
} from '../../src/connect/volume-folders.ts';

const execFileAsync = promisify(execFile);
const NEVER = new AbortController().signal;

const PROFILE: ProductProfile = {
  applicationName: 'codium',
  commit: 'abc123',
  version: '1.2.3',
  release: '',
  quality: 'stable',
  serverApplicationName: 'codium-server',
  serverDataFolderName: '.vscodium-server',
  serverDownloadRedirectHosts: [],
  serverDownloadUrlTemplate: '',
  serverLicense: [],
  serverLicenseUrl: '',
  dataFolderName: '.vscode-oss',
  tunnelApplicationName: 'codium-tunnel',
  urlProtocol: 'vscodium',
  cliDownloadUrlTemplate: '',
  updateUrl: '',
  downloadUrl: '',
};

/** A folder's mode bits with the sticky bit, as `stat` gives them in octal. */
function modeOf(folder: string): string {
  return (statSync(folder).mode & 0o1777).toString(8);
}

/** The launcher inside a commit folder. */
const LAUNCHER = 'bin/codium-server';

/** A volume under `root`: its root, its four folders (the server folder, its bin, its platform folder and the extensions cache) and its commit folder. */
interface Volume {
  volumeRoot: string;
  folders: string[];
  tree: string;
}

function volumeUnder(root: string): Volume {
  const volumeRoot = path.join(root, 'v');
  mkdirSync(volumeRoot, {recursive: true, mode: 0o755});
  chmodSync(volumeRoot, 0o755);
  const folders = [
    path.join(volumeRoot, 's'),
    path.join(volumeRoot, 's', 'bin'),
    path.join(volumeRoot, 's', 'bin', 'p'),
    path.join(volumeRoot, 'extensionsCache-codium'),
  ];
  return {volumeRoot, folders, tree: path.join(folders[2] ?? '', 'abc123')};
}

/** Puts a sealed tree with its launcher at `tree`. */
function sealedTree(tree: string): void {
  mkdirSync(path.join(tree, 'bin'), {recursive: true, mode: 0o755});
  writeFileSync(path.join(tree, LAUNCHER), '#!/bin/sh\n', {mode: 0o755});
  writeFileSync(path.join(tree, 'product.json'), '{}', {mode: 0o644});
}

/** A sealed tree with an extension folder `demo` in its extensions folder, whose modification time is long ago. */
function agedExtensions(volume: Volume): {
  extensions: string;
  demo: string;
  longAgo: Date;
} {
  sealedTree(volume.tree);
  const extensions = path.join(volume.tree, 'extensions');
  const demo = path.join(extensions, 'demo');
  mkdirSync(demo, {recursive: true});
  const longAgo = new Date('2020-01-01T00:00:00Z');
  utimesSync(extensions, longAgo, longAgo);
  return {extensions, demo, longAgo};
}

/** Runs the script in `/bin/sh` on `volume` and gives its result block's status and facts. */
async function runScriptOn(
  volume: Volume,
  firstInPath = '',
): Promise<{status: string; facts: Record<string, string>}> {
  const {stdout} = await execFileAsync(
    '/bin/sh',
    ['-c', VOLUME_FOLDERS_SCRIPT],
    {
      env: {
        PATH: `${firstInPath}${process.env.PATH ?? '/usr/bin:/bin'}`,
        VOLUME_ROOT: volume.volumeRoot,
        SHARED_FOLDER_1: volume.folders[0] ?? '',
        SHARED_FOLDER_2: volume.folders[1] ?? '',
        SHARED_FOLDER_3: volume.folders[2] ?? '',
        SHARED_FOLDER_4: volume.folders[3] ?? '',
        SHARED_TREE: volume.tree,
        SHARED_LAUNCHER: LAUNCHER,
      },
    },
  );
  const parsed = parseResult(stdout.split('\n'));
  if ('failure' in parsed) {
    throw new Error(`no result block in: ${stdout}`);
  }
  return {status: parsed.block.status, facts: parsed.block.serverFacts};
}

/** The entries of the folder that holds `entry` whose names start with its name, sorted. */
function besides(entry: string): string[] {
  return readdirSync(path.dirname(entry))
    .filter(name => name.startsWith(path.basename(entry)))
    .map(name => name.replace(/\.\d+$/, '.<pid>'))
    .sort();
}

/** A channel whose one script prints `lines` and ends as `ending` says. */
function rootChannelOf(
  lines: readonly string[],
  ending: ScriptEnding = {kind: 'exit', status: 0},
): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: [{interpreter: 'posixShell', matches: () => true, lines, ending}],
  });
}

/** Runs the step over `channel` for `platform` and gives the lines it logged. */
async function loggedBy(
  channel: RecordingChannel,
  platform = 'linux-x64',
): Promise<string[]> {
  const sink = new MemorySink();
  await prepareVolumeFolders(
    channel,
    PROFILE,
    platform,
    createLogger(sink, {minimumLevel: () => 'info'}),
    NEVER,
  );
  return sink.lines.map(line => line.message);
}

describe("C10's root step for the vscode volume (card containers-25)", () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'volume-folders-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('ruling-3604-server-tree: a fresh volume gets its server folders 0755 and its extensions cache 1777, each the installing user’s, and nothing else changes', async () => {
    const volume = volumeUnder(root);
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [result, volume.folders.map(modeOf), modeOf(volume.volumeRoot)],
      [
        {
          status: 'Ok',
          facts: {
            created: volume.folders.join(' '),
            repaired: '',
            movedAside: '',
            asideRemoved: '',
            asideLeft: '',
          },
        },
        ['755', '755', '755', '1777'],
        '755',
      ],
    );
  });

  it('ruling-3604-server-tree: a 0.1.0 volume’s 0777 folders, a 0700 folder and a volume root other users may write are given their modes, the root first', async () => {
    const volume = volumeUnder(root);
    chmodSync(volume.volumeRoot, 0o777);
    mkdirSync(volume.folders[2] ?? '', {recursive: true});
    chmodSync(volume.folders[0] ?? '', 0o777);
    chmodSync(volume.folders[1] ?? '', 0o700);
    chmodSync(volume.folders[2] ?? '', 0o777);
    mkdirSync(volume.folders[3] ?? '', {mode: 0o777});
    chmodSync(volume.folders[3] ?? '', 0o777);
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [result, volume.folders.map(modeOf), modeOf(volume.volumeRoot)],
      [
        {
          status: 'Ok',
          facts: {
            created: '',
            repaired: [volume.volumeRoot, ...volume.folders].join(' '),
            movedAside: '',
            asideRemoved: '',
            asideLeft: '',
          },
        },
        ['755', '755', '755', '1777'],
        '755',
      ],
    );
  });

  it('ruling-3604-server-tree: a link or a file in a folder’s place is moved aside and the folder made, and nothing is made where the link pointed', async () => {
    const volume = volumeUnder(root);
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(volume.folders[0] ?? '');
    symlinkSync(elsewhere, volume.folders[1] ?? '');
    writeFileSync(volume.folders[3] ?? '', 'planted');
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [
        result.facts.movedAside,
        statSync(volume.folders[1] ?? '').isDirectory(),
        modeOf(volume.folders[2] ?? ''),
        readdirSync(elsewhere),
        besides(volume.folders[1] ?? ''),
        besides(volume.folders[3] ?? ''),
      ],
      [
        [volume.folders[1], volume.folders[3]].join(' '),
        true,
        '755',
        [],
        ['bin', 'bin.replaced.<pid>'],
        ['extensionsCache-codium', 'extensionsCache-codium.replaced.<pid>'],
      ],
    );
  });

  it('ruling-3604-server-tree: a sealed commit folder with its launcher is kept as it is', async () => {
    const volume = volumeUnder(root);
    sealedTree(volume.tree);
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [result.facts.movedAside, besides(volume.tree)],
      ['', ['abc123']],
    );
  });

  it('ruling-3850-tree-readable: a sealed commit folder that an earlier version left with files only its owner can read is made readable in place, with a link and its target left alone', async () => {
    const volume = volumeUnder(root);
    sealedTree(volume.tree);
    const manifest = path.join(
      volume.tree,
      'extensions',
      'demo',
      'package.json',
    );
    const closed = path.join(volume.tree, 'extensions', 'private');
    const script = path.join(volume.tree, 'bin', 'helper');
    const target = path.join(root, 'outside.json');
    mkdirSync(path.dirname(manifest), {recursive: true});
    mkdirSync(closed, {recursive: true});
    writeFileSync(manifest, '{}', {mode: 0o600});
    writeFileSync(path.join(closed, 'package.json'), '{}', {mode: 0o600});
    chmodSync(closed, 0o700);
    writeFileSync(script, '#!/bin/sh\n', {mode: 0o700});
    writeFileSync(target, '{}', {mode: 0o600});
    symlinkSync(target, path.join(volume.tree, 'link.json'));
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [
        result.status,
        result.facts.movedAside,
        besides(volume.tree),
        [manifest, closed, script, target].map(entry =>
          (statSync(entry).mode & 0o777).toString(8),
        ),
      ],
      ['Ok', '', ['abc123'], ['644', '755', '755', '600']],
    );
  });

  it('ruling-3850-tree-readable: a repair that changes an entry gives the tree’s extensions folder a new modification time, which is what invalidates the server’s scan of its built-in extensions', async () => {
    const volume = volumeUnder(root);
    const {extensions, demo, longAgo} = agedExtensions(volume);
    const manifest = path.join(demo, 'package.json');
    writeFileSync(manifest, '{}', {mode: 0o600});
    await runScriptOn(volume);
    deepStrictEqual(
      [
        (statSync(manifest).mode & 0o777).toString(8),
        statSync(extensions).mtimeMs > longAgo.getTime(),
      ],
      ['644', true],
    );
  });

  it('ruling-3850-tree-readable: a tree whose only closed entry is a folder others can read but not search is repaired too, and its extensions folder is touched', async () => {
    const volume = volumeUnder(root);
    const {extensions, demo, longAgo} = agedExtensions(volume);
    writeFileSync(path.join(demo, 'package.json'), '{}', {mode: 0o644});
    chmodSync(demo, 0o744);
    await runScriptOn(volume);
    deepStrictEqual(
      [
        (statSync(demo).mode & 0o777).toString(8),
        statSync(extensions).mtimeMs > longAgo.getTime(),
      ],
      ['755', true],
    );
  });

  it('ruling-3850-tree-readable: a tree that is already readable keeps the modification time of its extensions folder, so the server’s scan stays valid', async () => {
    const volume = volumeUnder(root);
    const {extensions, demo, longAgo} = agedExtensions(volume);
    writeFileSync(path.join(demo, 'package.json'), '{}', {mode: 0o644});
    await runScriptOn(volume);
    deepStrictEqual(statSync(extensions).mtimeMs, longAgo.getTime());
  });

  it('ruling-3850-tree-readable: a volume with no commit folder yet runs nothing on it and stays Ok', async () => {
    const volume = volumeUnder(root);
    const result = await runScriptOn(volume);
    deepStrictEqual([result.status, existsSync(volume.tree)], ['Ok', false]);
  });

  it('ruling-3850-tree-readable: a commit folder that cannot be made readable is reported and the step is not Ok', async () => {
    const volume = volumeUnder(root);
    sealedTree(volume.tree);
    const sealed = path.join(volume.tree, 'sealed');
    mkdirSync(sealed, {mode: 0o000});
    try {
      const result = await runScriptOn(volume);
      deepStrictEqual(
        [result.status, result.facts.writeFailedPath],
        ['CreateInstallDirFailed', volume.tree],
      );
    } finally {
      chmodSync(sealed, 0o755);
    }
  });

  it('ruling-3850-tree-readable: a commit folder that fails its check and cannot be moved aside is not repaired in place: the step is not Ok and no entry changes its mode', async () => {
    const volume = volumeUnder(root);
    sealedTree(volume.tree);
    const manifest = path.join(volume.tree, 'package.json');
    writeFileSync(manifest, '{}', {mode: 0o600});
    chmodSync(path.join(volume.tree, 'product.json'), 0o666);
    const tools = path.join(root, 'tools');
    mkdirSync(tools);
    writeFileSync(path.join(tools, 'mv'), '#!/bin/sh\nexit 1\n', {mode: 0o755});
    const result = await runScriptOn(volume, `${tools}:`);
    deepStrictEqual(
      [
        result.status,
        result.facts.writeFailedPath,
        (statSync(manifest).mode & 0o777).toString(8),
      ],
      ['CreateInstallDirFailed', volume.tree, '600'],
    );
  });

  it('ruling-3604-server-tree: a commit folder with a file other users may write, a folder others may write, no launcher, or a link in its place is moved aside under a name no install takes, and then removed', async () => {
    const shapes: Array<(tree: string) => void> = [
      tree => {
        sealedTree(tree);
        chmodSync(path.join(tree, 'product.json'), 0o666);
      },
      tree => {
        sealedTree(tree);
        chmodSync(path.join(tree, 'bin'), 0o775);
      },
      tree => {
        sealedTree(tree);
        rmSync(path.join(tree, LAUNCHER));
      },
      tree => {
        const planted = path.join(path.dirname(tree), 'planted');
        sealedTree(planted);
        symlinkSync(planted, tree);
      },
    ];
    const outcomes = [];
    for (const [index, shape] of shapes.entries()) {
      const volume = volumeUnder(path.join(root, String(index)));
      mkdirSync(volume.folders[2] ?? '', {recursive: true});
      shape(volume.tree);
      const result = await runScriptOn(volume);
      outcomes.push([
        result.facts.movedAside,
        result.facts.asideRemoved?.replace(/\.\d+$/, '.<pid>'),
        besides(volume.tree),
      ]);
    }
    deepStrictEqual(
      outcomes,
      shapes.map((shape, index) => [
        path.join(root, String(index), 'v', 's', 'bin', 'p', 'abc123'),
        `${path.join(root, String(index), 'v', 's', 'bin', 'p', 'abc123')}_replaced.<pid>`,
        [],
      ]),
    );
  });

  it('ruling-3604-server-tree: a tree an earlier connect moved aside is removed, even one another user could write, and the reference’s own partials and other names stay', async () => {
    const volume = volumeUnder(root);
    const platformFolder = volume.folders[2] ?? '';
    mkdirSync(platformFolder, {recursive: true});
    sealedTree(volume.tree);
    const leftover = `${volume.tree}_replaced.7`;
    mkdirSync(path.join(leftover, 'bin', 'deep'), {
      recursive: true,
      mode: 0o777,
    });
    chmodSync(leftover, 0o777);
    writeFileSync(path.join(leftover, 'bin', 'deep', 'file'), 'x', {
      mode: 0o666,
    });
    const partial = `${volume.tree}_1700000000000`;
    mkdirSync(partial);
    const otherName = `${volume.tree}_replaced.x`;
    mkdirSync(otherName);
    const result = await runScriptOn(volume);
    deepStrictEqual(
      [
        result.facts.asideRemoved,
        result.facts.asideLeft,
        readdirSync(platformFolder).sort(),
      ],
      [leftover, '', ['abc123', 'abc123_1700000000000', 'abc123_replaced.x']],
    );
  });

  it('ruling-3604-server-tree: a folder that cannot be made is reported, and nothing under it or after it is touched', async () => {
    const volume = volumeUnder(root);
    chmodSync(volume.volumeRoot, 0o555);
    try {
      const result = await runScriptOn(volume);
      deepStrictEqual(
        [
          result.status,
          result.facts.created,
          result.facts.writeFailedPath,
          result.facts.writeFailedError?.startsWith('mkdir: '),
          result.facts.writeFailedError?.includes('\n'),
          readdirSync(volume.volumeRoot),
        ],
        ['CreateInstallDirFailed', '', volume.folders[0], true, false, []],
      );
    } finally {
      chmodSync(volume.volumeRoot, 0o755);
    }
  });

  it('contracts §5.2: the script is the fixed text and the folders come in the environment', async () => {
    const channel = rootChannelOf([RESULT_BEGIN, 'status=Ok', RESULT_END]);
    await loggedBy(channel);
    const [call] = channel.calls;
    deepStrictEqual(
      call?.operation === 'runScript'
        ? [
            call.request.script === VOLUME_FOLDERS_SCRIPT,
            call.request.interpreter,
            call.request.environment,
            call.request.input,
          ]
        : [],
      [
        true,
        'posixShell',
        {
          VOLUME_ROOT: '/vscode',
          SHARED_FOLDER_1: '/vscode/codium-server',
          SHARED_FOLDER_2: '/vscode/codium-server/bin',
          SHARED_FOLDER_3: '/vscode/codium-server/bin/linux-x64',
          SHARED_FOLDER_4: '/vscode/extensionsCache-codium',
          SHARED_TREE: '/vscode/codium-server/bin/linux-x64/abc123',
          SHARED_LAUNCHER: 'bin/codium-server',
        },
        {kind: 'text', text: ''},
      ],
    );
  });

  it('contracts §5.2: folders made log "the volume\'s shared folders were created"', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([
          RESULT_BEGIN,
          'status=Ok',
          'server.created=/vscode/a/bin /vscode/a/bin/linux-x64',
          RESULT_END,
        ]),
      ),
      [
        "the volume's shared folders were created: /vscode/a/bin, /vscode/a/bin/linux-x64",
      ],
    );
  });

  it('contracts §5.2: nothing made logs "the volume\'s shared folders all exist"', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([
          RESULT_BEGIN,
          'status=Ok',
          'server.created=',
          RESULT_END,
        ]),
      ),
      ["the volume's shared folders all exist"],
    );
  });

  it('ruling-3604-server-tree: folders given their modes and folders moved aside log a line each', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([
          RESULT_BEGIN,
          'status=Ok',
          'server.created=/vscode/a/bin',
          'server.repaired=/vscode /vscode/a',
          'server.movedAside=/vscode/a/bin/linux-x64/abc123',
          'server.asideRemoved=/vscode/a/bin/linux-x64/abc123_replaced.9',
          'server.asideLeft=/vscode/a/bin/linux-x64/abc123_replaced.4',
          RESULT_END,
        ]),
      ),
      [
        "the volume's shared folders were created: /vscode/a/bin",
        "the volume's shared folders were made root’s and closed to other users: /vscode, /vscode/a",
        "the volume's shared folders were moved aside: /vscode/a/bin/linux-x64/abc123",
        "the volume's shared folders moved aside were removed: /vscode/a/bin/linux-x64/abc123_replaced.9",
        "the volume's shared folders moved aside could not be removed: /vscode/a/bin/linux-x64/abc123_replaced.4",
      ],
    );
  });

  it('contracts §5.2: a folder that could not be settled logs "the volume\'s shared folder … could not be settled"', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([
          RESULT_BEGIN,
          'status=CreateInstallDirFailed',
          'server.created=',
          'server.writeFailedPath=/vscode/a',
          'server.writeFailedError=mkdir: /vscode/a: Read-only file system',
          RESULT_END,
        ]),
      ),
      [
        "the volume's shared folder /vscode/a could not be settled: mkdir: /vscode/a: Read-only file system",
      ],
    );
  });

  it('contracts §5.2: a failed block without its facts still logs one line', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([
          RESULT_BEGIN,
          'status=CreateInstallDirFailed',
          RESULT_END,
        ]),
      ),
      ["the volume's shared folder  could not be settled: "],
    );
  });

  it('contracts §5.2: a block with no created fact logs that all exist', async () => {
    deepStrictEqual(
      await loggedBy(rootChannelOf([RESULT_BEGIN, 'status=Ok', RESULT_END])),
      ["the volume's shared folders all exist"],
    );
  });

  it('contracts §5.2: a channel that failed logs "the volume\'s shared folders were not prepared"', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf([], {
          kind: 'fail',
          failure: {kind: 'spawnFailed', detail: 'docker: not found'},
        }),
      ),
      [
        "the volume's shared folders were not prepared: spawnFailed: docker: not found",
      ],
    );
  });

  it('contracts §5.2: no result block logs "the root step gave no result"', async () => {
    deepStrictEqual(
      await loggedBy(
        rootChannelOf(['unable to find user root'], {
          kind: 'exit',
          status: 126,
        }),
      ),
      [
        "the volume's shared folders were not prepared: the root step gave no result (exit 126: unable to find user root)",
      ],
    );
  });

  it('#3604: the step gives why the volume’s tree can’t be used, when the container ran no command as root, the volume could not be settled or the platform is no folder name, and nothing when it was settled', async () => {
    function refusalOf(
      channel: RecordingChannel,
      platform = 'linux-x64',
    ): Promise<string | undefined> {
      return prepareVolumeFolders(
        channel,
        PROFILE,
        platform,
        createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
        NEVER,
      );
    }
    deepStrictEqual(
      [
        await refusalOf(rootChannelOf([RESULT_BEGIN, 'status=Ok', RESULT_END])),
        await refusalOf(
          rootChannelOf([
            RESULT_BEGIN,
            'status=CreateInstallDirFailed',
            RESULT_END,
          ]),
        ),
        await refusalOf(
          rootChannelOf([], {
            kind: 'fail',
            failure: {kind: 'spawnFailed', detail: 'docker: not found'},
          }),
        ),
        await refusalOf(rootChannelOf([], {kind: 'exit', status: 1})),
        await refusalOf(rootChannelOf([]), 'Linux x64'),
      ],
      [
        undefined,
        "the root step could not settle the volume: the volume's shared folder  could not be settled: ",
        'the container ran no command as root: spawnFailed: docker: not found',
        'the container ran no command as root: the root step gave no result (exit 1: )',
        'the platform "Linux x64" is not a folder name',
      ],
    );
  });

  it('contracts §5.2: the folders are the product’s server folder, its bin, its platform folder and the extensions cache', () => {
    deepStrictEqual(sharedFoldersOf(PROFILE, 'alpine-arm64'), [
      '/vscode/codium-server',
      '/vscode/codium-server/bin',
      '/vscode/codium-server/bin/alpine-arm64',
      '/vscode/extensionsCache-codium',
    ]);
  });

  it('contracts §5.2: the platform folder is the server tree’s parent', () => {
    deepStrictEqual(
      ['linux-x64', 'alpine-arm64'].map(
        platform =>
          sharedFoldersOf(PROFILE, platform)?.[2] ===
          cacheFolders(PROFILE, PROFILE.commit, platform, true)
            .serverTree?.split('/')
            .slice(0, -1)
            .join('/'),
      ),
      [true, true],
    );
  });

  it("contracts §5.2: a platform that isn't a folder name skips the root step", async () => {
    const channel = rootChannelOf([]);
    deepStrictEqual(
      [
        ['linux-x64;rm', 'Linux-x64', ''].map(platform =>
          sharedFoldersOf(PROFILE, platform),
        ),
        await loggedBy(channel, 'linux-x64;rm'),
        channel.calls,
      ],
      [
        [undefined, undefined, undefined],
        [
          'the volume\'s shared folders were not prepared: the platform "linux-x64;rm" is not a folder name',
        ],
        [],
      ],
    );
  });
});
