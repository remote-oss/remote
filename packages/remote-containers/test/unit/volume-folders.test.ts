import {deepStrictEqual} from 'node:assert';
import {execFile, execFileSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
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
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import type {ProductProfile} from 'lib-product';
import {cacheFolders, parseResult, RESULT_BEGIN, RESULT_END} from 'lib-server';
import {
  ASIDE_EMPTYING_SCRIPT,
  ASIDE_REMOVAL_SCRIPT,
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

/** Runs `script` in `/bin/sh` with `environment` and `path` and gives its result block's status and facts. */
async function runShell(
  script: string,
  environment: Record<string, string>,
  path = process.env.PATH ?? '/usr/bin:/bin',
): Promise<{status: string; facts: Record<string, string>}> {
  const {stdout} = await execFileAsync('/bin/sh', ['-c', script], {
    env: {PATH: path, ...environment},
  });
  const parsed = parseResult(stdout.split('\n'));
  if ('failure' in parsed) {
    throw new Error(`no result block in: ${stdout}`);
  }
  return {status: parsed.block.status, facts: parsed.block.serverFacts};
}

/**
 * A folder beside `volume` holding a `stat` that gives `owner` as the user owning every tree moved aside and `group` as
 * its group, and runs the machine's own `stat` for anything else, standing in for a tree another user owns.
 */
function statGiving(volume: Volume, owner: string, group: string): string {
  const tools = path.join(path.dirname(volume.volumeRoot), 'tools');
  mkdirSync(tools, {recursive: true});
  const machineStat = execFileSync('/bin/sh', ['-c', 'command -v stat'])
    .toString()
    .trim();
  writeFileSync(
    path.join(tools, 'stat'),
    [
      '#!/bin/sh',
      'case "$*" in',
      `  *%u:%g*_replaced.*) echo '${owner}:${group}' ;;`,
      `  *%u*_replaced.*) echo '${owner}' ;;`,
      `  *%g*_replaced.*) echo '${group}' ;;`,
      `  *) exec '${machineStat}' "$@" ;;`,
      'esac',
      '',
    ].join('\n'),
    {mode: 0o755},
  );
  return tools;
}

/** Who owns each tree moved aside, as the stand-in `stat` tells it, and the accounts file's lines. */
interface Owners {
  owner: string;
  group: string;
  accounts: readonly string[];
}

/**
 * Runs the step's script in `/bin/sh` on `volume` and gives its result block's status and facts; with `owners`, every
 * tree moved aside reads as that user's and group's, and the accounts are those lines.
 */
function runScriptOn(
  volume: Volume,
  owners?: Owners,
  firstInPath = '',
): Promise<{status: string; facts: Record<string, string>}> {
  const accounts = path.join(path.dirname(volume.volumeRoot), 'passwd');
  writeFileSync(
    accounts,
    (owners?.accounts ?? []).map(line => `${line}\n`).join(''),
  );
  const machinePath = process.env.PATH ?? '/usr/bin:/bin';
  return runShell(
    VOLUME_FOLDERS_SCRIPT,
    {
      VOLUME_ROOT: volume.volumeRoot,
      SHARED_FOLDER_1: volume.folders[0] ?? '',
      SHARED_FOLDER_2: volume.folders[1] ?? '',
      SHARED_FOLDER_3: volume.folders[2] ?? '',
      SHARED_FOLDER_4: volume.folders[3] ?? '',
      SHARED_TREE: volume.tree,
      SHARED_LAUNCHER: LAUNCHER,
      ACCOUNTS_FILE: accounts,
    },
    firstInPath +
      (owners === undefined
        ? machinePath
        : `${statGiving(volume, owners.owner, owners.group)}:${machinePath}`),
  );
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

/** A channel as another user that no step may ask for. */
function noOwnerChannel(user: string): never {
  throw new Error(`no channel as ${user} was expected`);
}

/** Runs the step over `channel` and `channelAs` for `platform` and gives the lines it logged. */
async function loggedBy(
  channel: RecordingChannel,
  platform = 'linux-x64',
  channelAs: (user: string) => RecordingChannel = noOwnerChannel,
): Promise<string[]> {
  const sink = new MemorySink();
  await prepareVolumeFolders(
    channel,
    channelAs,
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

  describeHostScriptRuns('over the host’s shell', () => {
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
              asideOwned: '',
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
              asideOwned: '',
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

    it('ruling-3850-tree-readable: the repair of a tree that has no extensions folder makes none', async () => {
      const volume = volumeUnder(root);
      sealedTree(volume.tree);
      const manifest = path.join(volume.tree, 'package.json');
      writeFileSync(manifest, '{}', {mode: 0o600});
      await runScriptOn(volume);
      deepStrictEqual(
        [
          (statSync(manifest).mode & 0o777).toString(8),
          existsSync(path.join(volume.tree, 'extensions')),
        ],
        ['644', false],
      );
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
      writeFileSync(path.join(tools, 'mv'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      });
      const result = await runScriptOn(volume, undefined, `${tools}:`);
      deepStrictEqual(
        [
          result.status,
          result.facts.writeFailedPath,
          (statSync(manifest).mode & 0o777).toString(8),
        ],
        ['CreateInstallDirFailed', volume.tree, '600'],
      );
    });

    it('ruling-3604-server-tree: a commit folder with a file other users may write, a folder others may write, no launcher, or a link in its place is moved aside under a name no install takes; the tree with no launcher, which only the step’s user may write, and the link are then removed', async () => {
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
        outcomes.push([result.facts.movedAside, besides(volume.tree)]);
      }
      deepStrictEqual(
        outcomes,
        shapes.map((shape, index) => [
          path.join(root, String(index), 'v', 's', 'bin', 'p', 'abc123'),
          index < 2 ? ['abc123_replaced.<pid>'] : [],
        ]),
      );
    });

    it('ruling-3604-server-tree: of what was moved aside now or by an earlier connect, a tree only its owner may write is named with that owner and left whole, one a third user may write stays, a link is removed and not followed, and the reference’s partials and other names are untouched', async () => {
      const volume = volumeUnder(root);
      const platformFolder = volume.folders[2] ?? '';
      mkdirSync(platformFolder, {recursive: true});
      sealedTree(volume.tree);
      const ownerOnly = `${volume.tree}_replaced.7`;
      sealedTree(ownerOnly);
      const shared = `${volume.tree}_replaced.8`;
      mkdirSync(path.join(shared, 'open'), {recursive: true});
      chmodSync(path.join(shared, 'open'), 0o777);
      const planted = path.join(root, 'planted');
      sealedTree(planted);
      const link = `${volume.tree}_replaced.9`;
      symlinkSync(planted, link);
      mkdirSync(`${volume.tree}_1700000000000`);
      mkdirSync(`${volume.tree}_replaced.x`);
      const result = await runScriptOn(volume, {
        owner: '4242',
        group: '4242',
        accounts: [],
      });
      deepStrictEqual(
        [
          result.facts.asideOwned,
          result.facts.asideLeft,
          result.facts.asideRemoved,
          readdirSync(ownerOnly).sort(),
          existsSync(path.join(planted, LAUNCHER)),
          readdirSync(platformFolder).sort(),
        ],
        [
          `4242:4242:${ownerOnly}`,
          shared,
          link,
          ['bin', 'product.json'],
          true,
          [
            'abc123',
            'abc123_1700000000000',
            'abc123_replaced.7',
            'abc123_replaced.8',
            'abc123_replaced.x',
          ],
        ],
      );
    });

    it('ruling-3604-server-tree: a tree its owner empties is named with the primary group of the owner’s account, never the group the tree has, and with the owner’s own id when the account is missing or its group is 0', async () => {
      const cases: Array<[string, readonly string[]]> = [
        ['0', ['dev:x:4242:1000::/home/dev:/bin/sh']],
        ['42', ['dev:x:4242:1000::/home/dev:/bin/sh']],
        ['0', ['other:x:4243:1000::/home/other:/bin/sh']],
        ['42', ['dev:x:4242:0::/home/dev:/bin/sh']],
      ];
      const named = [];
      for (const [index, [group, accounts]] of cases.entries()) {
        const volume = volumeUnder(path.join(root, String(index)));
        mkdirSync(volume.folders[2] ?? '', {recursive: true});
        sealedTree(`${volume.tree}_replaced.7`);
        const result = await runScriptOn(volume, {
          owner: '4242',
          group,
          accounts,
        });
        named.push(result.facts.asideOwned?.replace(/:\/.*$/, ''));
      }
      deepStrictEqual(named, [
        '4242:1000',
        '4242:1000',
        '4242:4242',
        '4242:4242',
      ]);
    });

    it('ruling-3604-server-tree: a tree moved aside that only the step’s own user may write is removed by the step, and one whose top folder is that user’s with a folder inside that others may write stays as it is and is reported', async () => {
      const volume = volumeUnder(root);
      mkdirSync(volume.folders[2] ?? '', {recursive: true});
      const rootOnly = `${volume.tree}_replaced.7`;
      sealedTree(rootOnly);
      const opened = `${volume.tree}_replaced.8`;
      sealedTree(opened);
      mkdirSync(path.join(opened, 'open'));
      chmodSync(path.join(opened, 'open'), 0o777);
      const result = await runScriptOn(volume);
      deepStrictEqual(
        [
          result.facts.asideRemoved,
          result.facts.asideLeft,
          result.facts.asideOwned,
          existsSync(rootOnly),
          readdirSync(opened).sort(),
          modeOf(opened),
        ],
        [rootOnly, opened, '', false, ['bin', 'open', 'product.json'], '755'],
      );
    });

    it('ruling-3604-server-tree: a step that failed names no moved-aside tree and removes none', async () => {
      const volume = volumeUnder(root);
      for (const folder of volume.folders.slice(0, 3)) {
        mkdirSync(folder, {recursive: true});
        chmodSync(folder, 0o755);
      }
      const leftover = `${volume.tree}_replaced.7`;
      sealedTree(leftover);
      const link = `${volume.tree}_replaced.8`;
      symlinkSync(leftover, link);
      chmodSync(volume.volumeRoot, 0o555);
      try {
        const result = await runScriptOn(volume, {
          owner: '4242',
          group: '4242',
          accounts: [],
        });
        deepStrictEqual(
          [
            result.status,
            result.facts.writeFailedPath,
            result.facts.asideOwned,
            result.facts.asideRemoved,
            readdirSync(volume.folders[2] ?? '').sort(),
          ],
          [
            'CreateInstallDirFailed',
            volume.folders[3],
            '',
            '',
            ['abc123_replaced.7', 'abc123_replaced.8'],
          ],
        );
      } finally {
        chmodSync(volume.volumeRoot, 0o755);
      }
    });

    it('ruling-3604-server-tree: the owner’s emptying removes every entry of the tree, hidden ones too, and nothing a link inside it points to, and leaves the top folder', async () => {
      const tree = path.join(root, 'abc123_replaced.7');
      sealedTree(tree);
      writeFileSync(path.join(tree, '.hidden'), 'x');
      writeFileSync(path.join(tree, '..dots'), 'x');
      const otherCommit = path.join(root, 'def456');
      sealedTree(otherCommit);
      const rootsFile = path.join(root, 'kept');
      writeFileSync(rootsFile, 'x');
      symlinkSync(otherCommit, path.join(tree, 'commit'));
      symlinkSync(rootsFile, path.join(tree, 'bin', 'file'));
      await execFileAsync('/bin/sh', ['-c', ASIDE_EMPTYING_SCRIPT], {
        env: {PATH: process.env.PATH ?? '/usr/bin:/bin', ASIDE_TREE: tree},
      });
      deepStrictEqual(
        [
          readdirSync(tree),
          readdirSync(otherCommit).sort(),
          existsSync(rootsFile),
        ],
        [[], ['bin', 'product.json'], true],
      );
    });

    it('ruling-3604-server-tree: root’s removal removes each named folder that is empty and reports the others, which stay', async () => {
      const empty = path.join(root, 'abc123_replaced.1');
      mkdirSync(empty);
      const full = path.join(root, 'abc123_replaced.2');
      mkdirSync(path.join(full, 'inside'), {recursive: true});
      const result = await runShell(ASIDE_REMOVAL_SCRIPT, {
        ASIDE_TREES: `${empty} ${full}`,
      });
      deepStrictEqual(
        [
          result.status,
          result.facts.asideRemoved,
          result.facts.asideLeft,
          existsSync(empty),
          readdirSync(full),
        ],
        ['Ok', empty, full, false, ['inside']],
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
  });

  it('ruling-3604-server-tree: each tree the step names with its owner is emptied over that owner’s channel, then root removes the empty folders, and the log names what was removed and what stays; a tree outside the platform folder or under another name is given to no one', async () => {
    const seven = '/vscode/codium-server/bin/linux-x64/abc123_replaced.7';
    const eight = '/vscode/codium-server/bin/linux-x64/abc123_replaced.8';
    const rootChannel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        {
          interpreter: 'posixShell',
          matches: script => script === VOLUME_FOLDERS_SCRIPT,
          lines: [
            RESULT_BEGIN,
            'status=Ok',
            `server.asideOwned=1000:1000:${seven} 1001:1001:${eight} 1000:1000:/vscode/other/abc123_replaced.3 1000:1000:${seven}x stray`,
            RESULT_END,
          ],
          ending: {kind: 'exit', status: 0},
        },
        {
          interpreter: 'posixShell',
          matches: script => script === ASIDE_REMOVAL_SCRIPT,
          lines: [
            RESULT_BEGIN,
            'status=Ok',
            `server.asideRemoved=${seven}`,
            `server.asideLeft=${eight}`,
            RESULT_END,
          ],
          ending: {kind: 'exit', status: 0},
        },
      ],
    });
    const owners: Array<[string, RecordingChannel]> = [];
    const logged = await loggedBy(rootChannel, 'linux-x64', user => {
      const channel = rootChannelOf([]);
      owners.push([user, channel]);
      return channel;
    });
    deepStrictEqual(
      [
        owners.map(([user, channel]) => [
          user,
          channel.calls.map(call =>
            call.operation === 'runScript'
              ? [
                  call.request.script === ASIDE_EMPTYING_SCRIPT,
                  call.request.environment,
                ]
              : [],
          ),
        ]),
        rootChannel.calls.map(call =>
          call.operation === 'runScript'
            ? call.request.environment.ASIDE_TREES
            : '',
        ),
        logged,
      ],
      [
        [
          ['1000:1000', [[true, {ASIDE_TREE: seven}]]],
          ['1001:1001', [[true, {ASIDE_TREE: eight}]]],
        ],
        [undefined, `${seven} ${eight}`],
        [
          `the volume's shared folders moved aside were removed: ${seven}`,
          `the volume's shared folders moved aside could not be removed: ${eight}`,
        ],
      ],
    );
  });

  it('ruling-3604-server-tree: when root’s removal gives no result, every tree given to its owner is logged as not removed', async () => {
    const seven = '/vscode/codium-server/bin/linux-x64/abc123_replaced.7';
    const endings: Array<{lines: string[]; ending: ScriptEnding}> = [
      {
        lines: [],
        ending: {
          kind: 'fail',
          failure: {kind: 'spawnFailed', detail: 'docker: not found'},
        },
      },
      {lines: [], ending: {kind: 'exit', status: 1}},
      {
        lines: [RESULT_BEGIN, 'status=Ok', RESULT_END],
        ending: {kind: 'exit', status: 0},
      },
    ];
    const logs = [];
    for (const {lines, ending} of endings) {
      const rootChannel = new RecordingChannel({
        identity: 'c1',
        platformHint: 'linux',
        scripts: [
          {
            interpreter: 'posixShell',
            matches: script => script === VOLUME_FOLDERS_SCRIPT,
            lines: [
              RESULT_BEGIN,
              'status=Ok',
              `server.asideOwned=1000:1000:${seven}`,
              RESULT_END,
            ],
            ending: {kind: 'exit', status: 0},
          },
          {
            interpreter: 'posixShell',
            matches: script => script === ASIDE_REMOVAL_SCRIPT,
            lines,
            ending,
          },
        ],
      });
      logs.push(
        await loggedBy(rootChannel, 'linux-x64', () => rootChannelOf([])),
      );
    }
    deepStrictEqual(logs, [
      [
        `the volume's shared folders moved aside could not be removed: ${seven}`,
      ],
      [
        `the volume's shared folders moved aside could not be removed: ${seven}`,
      ],
      ["the volume's shared folders all exist"],
    ]);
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
          ACCOUNTS_FILE: '/etc/passwd',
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
        noOwnerChannel,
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
