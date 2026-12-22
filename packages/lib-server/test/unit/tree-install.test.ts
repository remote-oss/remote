import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {PROGRESS_PREFIX, parseResult, scriptFor} from '../../src/index.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  blockOf,
  callsOf,
  fakeHost,
  type FakeHost,
  installFolder,
  parametersFor,
  runScript,
  single,
} from './fake-host.ts';

/** The commit folder of the baseline parameters, and the epoch suffix of their staging siblings. */
const COMMIT = 'abc1230000000000000000000000000000000000';
const SUFFIX = '1700000000000';

/** The launcher the tree must hold for it to be complete. */
const LAUNCHER = 'bin/launcher';

/** The shared tree of a commit on the fake host's volume. */
function treeOf(host: FakeHost, commit = COMMIT): string {
  return path.join(host.home, 'volume', 'bin', 'linux-x64', commit);
}

/** The baseline parameters with a tree and a client-placed archive, and a lock name no other host shares. */
function treeParameters(host: FakeHost, archive = host.archive) {
  const parameters = parametersFor();
  parameters.installTree = treeOf(host);
  parameters.archivePath = archive;
  parameters.lock.filePrefix = `boot-lock.${path.basename(path.dirname(host.home))}`;
  return parameters;
}

/** The result of installing an archive that is not an archive: the file is written into the host's home first. */
function blockOfNotAnArchive(host: FakeHost): ReturnType<typeof blockOf> {
  const broken = path.join(host.home, 'broken.tar.gz');
  writeFileSync(broken, 'not an archive');
  return blockOf(host, single('install'), treeParameters(host, broken));
}

/** The facts the server reported in a step. */
function serverFacts(
  host: FakeHost,
  step: Parameters<typeof single>[0],
  parameters = treeParameters(host),
): Record<string, string> {
  const block = blockOf(host, single(step), parameters);
  return block === 'none' ? {} : block.serverFacts;
}

/** The status of a step. */
function statusOf(
  host: FakeHost,
  step: Parameters<typeof single>[0],
  parameters = treeParameters(host),
): string {
  const block = blockOf(host, single(step), parameters);
  return block === 'none' ? 'none' : block.status;
}

/** Whether a fact holds a non-negative integer, as the KiB `df` reports free space. */
function isFreeSpace(fact: string | undefined): boolean {
  return (
    fact !== undefined && Number.isInteger(Number(fact)) && Number(fact) >= 0
  );
}

/** Whether a fact holds an integer other than zero, as a tool exits on a failed unpack. */
function isToolStatus(fact: string | undefined): boolean {
  return (
    fact !== undefined && Number.isInteger(Number(fact)) && Number(fact) !== 0
  );
}

/** Puts a complete server into `folder`. */
function completeServer(folder: string, marker = 'launcher'): void {
  mkdirSync(path.join(folder, 'bin'), {recursive: true});
  writeFileSync(path.join(folder, LAUNCHER), `#!/bin/sh\n# ${marker}\n`);
  chmodSync(path.join(folder, LAUNCHER), 0o755);
}

/** The real `tar`, found on the machine. */
function realTar(host: FakeHost): string {
  return readlinkSync(path.join(host.tools, 'tar'));
}

/**
 * Replaces `tar` with a stand-in that records each call and the entries of the tree's parent folder, and runs the real
 * one. With `afterExtract`, a complete server is put at the tree once the extraction has run.
 */
function recordingTar(host: FakeHost, afterExtract = ''): string {
  const listing = path.join(host.home, 'tar-listing.txt');
  const real = realTar(host);
  const tarFile = path.join(host.tools, 'tar');
  rmSync(tarFile);
  writeFileSync(
    tarFile,
    [
      '#!/bin/sh',
      'echo "tar $*" >>"$STUB_LOG"',
      `echo "[$(ls '${path.dirname(treeOf(host))}' | tr '\\n' ' ')]" >>'${listing}'`,
      `'${real}' "$@"`,
      'STATUS=$?',
      afterExtract === ''
        ? ''
        : `[ "$1" != -xzvf ] || { mkdir -p '${afterExtract}/bin'; printf '#!/bin/sh\\n# winner\\n' >'${afterExtract}/${LAUNCHER}'; chmod 755 '${afterExtract}/${LAUNCHER}'; }`,
      'exit $STATUS',
    ].join('\n'),
  );
  chmodSync(tarFile, 0o755);
  return listing;
}

/** Puts a stand-in `name` on the host's PATH that runs `lines` in place of the real tool. */
function replaceTool(host: FakeHost, name: string, lines: string[]): void {
  const file = path.join(host.tools, name);
  rmSync(file);
  writeFileSync(file, ['#!/bin/sh', ...lines].join('\n'));
  chmodSync(file, 0o755);
}

/** The entries of a folder, sorted. */
function entries(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/**
 * Replaces `mkdir` with a stand-in that refuses every name the case pattern matches and runs the real one for the
 * rest, installs, and answers with the install's status, the tree's parent folder's entries and the step the
 * failure named.
 */
function installWithRefusingMkdir(
  host: FakeHost,
  refusal: string,
): [string, string[], string | undefined] {
  const real = path.join(path.dirname(realTar(host)), 'mkdir');
  replaceTool(host, 'mkdir', [
    `case $1 in ${refusal}) exit 1 ;; esac`,
    `exec '${real}' "$@"`,
  ]);
  const block = blockOf(host, single('install'), treeParameters(host));
  return [
    block === 'none' ? 'none' : block.status,
    entries(path.dirname(treeOf(host))),
    block === 'none' ? undefined : block.installFacts.unpackStep,
  ];
}

describeHostScriptRuns(
  'the install into a shared tree (card containers-05)',
  () => {
    let host: FakeHost;

    beforeEach(() => {
      host = fakeHost();
    });

    afterEach(() => {
      runScript(host, single('kill'), treeParameters(host));
    });

    it('F-0503 AC-5: an install into an empty tree is Ok and leaves a complete tree', () => {
      deepStrictEqual(
        [
          statusOf(host, 'install'),
          existsSync(path.join(treeOf(host), LAUNCHER)),
        ],
        ['Ok', true],
      );
    });

    it('F-0503 AC-5: bin/<commit> is a symbolic link to the tree, made now', () => {
      const facts = serverFacts(host, 'install');
      deepStrictEqual(
        [
          facts.treeInstalled,
          facts.installLink,
          lstatSync(installFolder(host)).isSymbolicLink(),
          readlinkSync(installFolder(host)),
        ],
        ['yes', 'made', true, treeOf(host)],
      );
    });

    it('F-0503 BR-6: the unpack goes into a sibling named with an underscore and the epoch, and only the finished tree is named as the commit', () => {
      const listing = recordingTar(host);
      runScript(host, single('install'), treeParameters(host));
      const seen = readFileSync(listing, 'utf8').split('\n').filter(Boolean);
      deepStrictEqual(
        [
          seen.every(
            line =>
              line.includes(`${COMMIT}_${SUFFIX}`) &&
              !line.split(/[[\] ]/).includes(COMMIT),
          ),
          entries(path.dirname(treeOf(host))),
        ],
        [true, [COMMIT]],
      );
    });

    it('F-0503 AC-25: a partial sibling of an interrupted install is neither reused nor removed', () => {
      const leftover = `${treeOf(host)}_1600000000000`;
      mkdirSync(path.join(leftover, 'bin'), {recursive: true});
      writeFileSync(path.join(leftover, 'partial'), 'half');
      deepStrictEqual(
        [
          statusOf(host, 'install'),
          existsSync(path.join(treeOf(host), LAUNCHER)),
          readFileSync(path.join(leftover, 'partial'), 'utf8'),
        ],
        ['Ok', true, 'half'],
      );
    });

    it('F-0503 BR-6: an archive that does not unpack is UnpackFailed, removes its sibling and the stage beside it, and makes neither tree nor link', () => {
      const broken = path.join(host.home, 'broken.tar.gz');
      writeFileSync(broken, 'not an archive');
      const parameters = treeParameters(host, broken);
      deepStrictEqual(
        [
          statusOf(host, 'install', parameters),
          entries(path.dirname(treeOf(host))),
          existsSync(installFolder(host)),
        ],
        ['UnpackFailed', [], false],
      );
    });

    it('F-0503 7.E2 (card #4322): an archive that is not gzip fails at the extract step, with the tool status, its text and the free space', () => {
      const block = blockOfNotAnArchive(host);
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                isToolStatus(block.installFacts.unpackStatus),
                /gzip|tar/.test(block.installFacts.unpackError ?? ''),
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'extract', true, true, true]],
      );
    });

    it('F-0503 7.E2 (card #4322): a truncated archive fails at the extract step with a non-zero tool status and the free space', () => {
      const whole = readFileSync(host.archive);
      const truncated = path.join(host.home, 'truncated.tar.gz');
      writeFileSync(truncated, whole.subarray(0, Math.floor(whole.length / 2)));
      const block = blockOf(
        host,
        single('install'),
        treeParameters(host, truncated),
      );
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                isToolStatus(block.installFacts.unpackStatus),
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'extract', true, true]],
      );
    });

    it('F-0503 7.E2 (card #4322): a tar that lists but cannot extract names the extract step with its own exit and text', () => {
      replaceTool(host, 'tar', [
        'if [ "$1" = -tzf ]; then',
        "  printf 'server-1.0/\\nserver-1.0/bin/launcher\\nserver-1.0/product.json\\n'",
        '  exit 0',
        'fi',
        'printf "tar: cannot extract: denied\\n" >&2',
        'exit 2',
      ]);
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                block.installFacts.unpackStatus,
                block.installFacts.unpackError,
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'extract', '2', 'tar: cannot extract: denied', true]],
      );
    });

    it('F-0503 7.E2 (card #4322): a tar whose verbose listing goes to stderr, as bsdtar on macOS does, still steps the unpack progress in order', () => {
      const listing = Array.from(
        Array(20).keys(),
        index => `server-1.0/file-${String(index)}`,
      ).join('\n');
      replaceTool(host, 'tar', [
        'if [ "$1" = -tzf ]; then',
        `  printf '${listing}\n'`,
        '  exit 0',
        'fi',
        'if [ "$1" = -xzvf ]; then',
        `  printf '${listing}\n' >&2`,
        `  mkdir -p "$3/server-1.0/${path.dirname(LAUNCHER)}"`,
        `  printf '#!/bin/sh\n' >"$3/server-1.0/${LAUNCHER}"`,
        `  chmod 755 "$3/server-1.0/${LAUNCHER}"`,
        `  printf '{"commit":"0000000000000000000000000000000000000000"}\n' >"$3/server-1.0/product.json"`,
        '  exit 0',
        'fi',
        'exit 1',
      ]);
      const steps = runScript(host, single('install'), treeParameters(host))
        .filter(line => line.startsWith(`${PROGRESS_PREFIX} unpack `))
        .map(line => Number(line.split(' ')[2]));
      deepStrictEqual(
        steps,
        Array.from(Array(21).keys(), index => index * 5),
      );
    });

    it('F-0503 7.E2 (card #4322): a tar that keeps listing after a non-fatal error keeps its reason beside the generic Exiting line in unpackError, and no listing names', () => {
      const listing = Array.from(
        Array(20).keys(),
        index => `server-1.0/file-${String(index)}`,
      ).join('\n');
      replaceTool(host, 'tar', [
        'if [ "$1" = -tzf ]; then',
        "  printf 'server-1.0/\\nserver-1.0/bin/launcher\\nserver-1.0/product.json\\n'",
        '  exit 0',
        'fi',
        "printf 'tar: f7: Cannot open: Is a directory\\n' >&2",
        `printf '${listing}\n'`,
        "printf 'tar: Exiting with failure status due to previous errors\\n' >&2",
        'exit 2',
      ]);
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                (block.installFacts.unpackError ?? '').includes(
                  'Cannot open: Is a directory',
                ),
                (block.installFacts.unpackError ?? '').includes(
                  'Exiting with failure status',
                ),
                !(block.installFacts.unpackError ?? '').includes('file-'),
                block.installFacts.unpackStatus,
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'extract', true, true, true, '2', true]],
      );
    });

    it('F-0503 7.E2 (card #4322): a host whose df prints nothing leaves the failed unpack without a free-space fact', () => {
      replaceTool(host, 'df', [':']);
      const block = blockOfNotAnArchive(host);
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                block.installFacts.unpackFree,
              ],
        ],
        [['UnpackFailed', 'extract', undefined]],
      );
    });

    it('F-2402 7.E3: a host without tar leaves CommandMissing and makes neither tree nor link', () => {
      rmSync(path.join(host.tools, 'tar'));
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none' ? block : [block.status, block.installFacts.missing],
          existsSync(treeOf(host)),
          existsSync(installFolder(host)),
        ],
        [['CommandMissing', 'tar'], false, false],
      );
    });

    it('F-0503 BR-6: an archive without the launcher is UnpackFailed and leaves neither a tree, a sibling nor a link', () => {
      const source = path.join(host.home, 'no-launcher');
      mkdirSync(path.join(source, 'server'), {recursive: true});
      writeFileSync(path.join(source, 'server', 'product.json'), '{}');
      const archive = path.join(host.home, 'no-launcher.tar.gz');
      spawnSync('tar', ['-czf', archive, '-C', source, 'server']);
      deepStrictEqual(
        [
          statusOf(host, 'install', treeParameters(host, archive)),
          entries(path.dirname(treeOf(host))),
          existsSync(installFolder(host)),
        ],
        ['UnpackFailed', [], false],
      );
    });

    it('F-0503 7.E2 (card #4322): an archive without the launcher names the launcherMissing step and the free space', () => {
      const source = path.join(host.home, 'no-launcher-facts');
      mkdirSync(path.join(source, 'server'), {recursive: true});
      writeFileSync(path.join(source, 'server', 'product.json'), '{}');
      const archive = path.join(host.home, 'no-launcher-facts.tar.gz');
      spawnSync('tar', ['-czf', archive, '-C', source, 'server']);
      const block = blockOf(
        host,
        single('install'),
        treeParameters(host, archive),
      );
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'launcherMissing', true]],
      );
    });

    it('F-0503 7.E2 (card #4322): a rewrite_identity that fails names the identity step and the free space', () => {
      const block = blockOf(host, single('install'), treeParameters(host), {
        rewriteScript: script =>
          script.replace('IDENTITY_FILE=$1/product.json', 'return 1'),
      });
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [
                block.status,
                block.installFacts.unpackStep,
                isFreeSpace(block.installFacts.unpackFree),
              ],
        ],
        [['UnpackFailed', 'identity', true]],
      );
    });

    it('containers-05 R5: a real folder without a launcher at bin/<commit> is replaced by the link', () => {
      runScript(host, single('install'), treeParameters(host));
      rmSync(installFolder(host));
      mkdirSync(installFolder(host));
      writeFileSync(path.join(installFolder(host), 'junk'), 'x');
      const facts = serverFacts(host, 'install');
      deepStrictEqual(
        [facts.installLink, readlinkSync(installFolder(host))],
        ['made', treeOf(host)],
      );
    });

    it('containers-05 R4: an incomplete folder at the tree makes the install UnpackFailed and leaves no sibling inside it', () => {
      mkdirSync(path.join(treeOf(host), 'bin'), {recursive: true});
      deepStrictEqual(
        [statusOf(host, 'install'), entries(treeOf(host))],
        ['UnpackFailed', ['bin']],
      );
    });

    it('F-0503 AC-7: a second data folder on the same volume reads no archive and links to the same tree', () => {
      runScript(host, single('install'), treeParameters(host));
      const listing = recordingTar(host);
      const second = treeParameters(host);
      second.dataFolderName = '.other-data';
      const facts = serverFacts(host, 'install', second);
      deepStrictEqual(
        [
          facts.treeInstalled,
          callsOf(host).filter(call => call.startsWith('tar')),
          existsSync(listing),
          readlinkSync(path.join(host.home, '.other-data', 'bin', COMMIT)),
        ],
        ['no', [], false, treeOf(host)],
      );
    });

    it('containers-05 R4: a complete tree that another container put in place meanwhile is kept, and the own sibling is removed', () => {
      recordingTar(host, treeOf(host));
      runScript(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          readFileSync(path.join(treeOf(host), LAUNCHER), 'utf8').includes(
            'winner',
          ),
          entries(path.dirname(treeOf(host))),
        ],
        [true, [COMMIT]],
      );
    });

    it("containers-05 R4: a rename that fails because another container's complete tree landed after the check uses that tree and removes the own sibling", () => {
      const real = path.join(path.dirname(realTar(host)), 'mv');
      const mvFile = path.join(host.tools, 'mv');
      rmSync(mvFile);
      writeFileSync(
        mvFile,
        [
          '#!/bin/sh',
          `case $1 in *_${SUFFIX}) cp -R "$1" "$2" && : >"$2/winner" && exit 1 ;; esac`,
          `exec '${real}' "$@"`,
        ].join('\n'),
      );
      chmodSync(mvFile, 0o755);
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none' ? 'none' : block.status,
          readlinkSync(installFolder(host)),
          existsSync(path.join(treeOf(host), 'winner')),
          entries(path.dirname(treeOf(host))),
        ],
        ['Ok', treeOf(host), true, [COMMIT]],
      );
    });

    it('containers-05 R4: a rename that fails with no complete tree at the target makes the install UnpackFailed and removes the sibling', () => {
      const real = path.join(path.dirname(realTar(host)), 'mv');
      replaceTool(host, 'mv', [
        `case $1 in *_${SUFFIX}) exit 1 ;; esac`,
        `exec '${real}' "$@"`,
      ]);
      deepStrictEqual(
        [statusOf(host, 'install'), entries(path.dirname(treeOf(host)))],
        ['UnpackFailed', []],
      );
    });

    it("F-0503 BR-6: a sibling of the same millisecond, another install's or an interrupted one's, is never reused: the install takes the next millisecond and leaves it as it was", () => {
      const held = `${treeOf(host)}_${SUFFIX}`;
      mkdirSync(held, {recursive: true});
      writeFileSync(path.join(held, 'partial'), 'left by another install');
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none' ? 'none' : block.status,
          existsSync(path.join(treeOf(host), LAUNCHER)),
          entries(held),
          entries(path.dirname(treeOf(host))),
        ],
        ['Ok', true, ['partial'], [COMMIT, `${COMMIT}_${SUFFIX}`]],
      );
    });

    it('F-0503 BR-6: an install that finds every one of its hundred sibling names taken is UnpackFailed at the sibling step and makes no sibling', () => {
      deepStrictEqual(installWithRefusingMkdir(host, `'${treeOf(host)}'_*`), [
        'UnpackFailed',
        [],
        'sibling',
      ]);
    });

    it('card #4481: a stage name that already exists is never reused or emptied: the unpack takes the next name and the install is Ok', () => {
      const real = path.join(path.dirname(realTar(host)), 'mkdir');
      const parent = path.dirname(treeOf(host));
      const mkdirFile = path.join(host.tools, 'mkdir');
      rmSync(mkdirFile);
      writeFileSync(
        mkdirFile,
        [
          '#!/bin/sh',
          'if [ "$#" = 1 ]; then',
          `  case $1 in '${parent}'/*.stage.*)`,
          '    PLANT=${1#*.stage.}',
          '    case $PLANT in',
          '      *[!0-9]*) ;;',
          `      *) [ -d "$1" ] || { '${real}' "$1" && printf planted >"$1/planted"; } ;;`,
          '    esac',
          '    ;;',
          '  esac',
          'fi',
          `exec '${real}' "$@"`,
        ].join('\n'),
      );
      chmodSync(mkdirFile, 0o755);
      const status = statusOf(host, 'install');
      const stages = entries(parent).filter(entry =>
        /\.stage\.\d+$/.test(entry),
      );
      const planted = path.join(parent, stages[0] ?? '');
      deepStrictEqual(
        [
          status,
          existsSync(path.join(treeOf(host), LAUNCHER)),
          stages.length,
          entries(planted),
          existsSync(path.join(planted, 'planted'))
            ? readFileSync(path.join(planted, 'planted'), 'utf8')
            : '',
        ],
        ['Ok', true, 1, ['planted'], 'planted'],
      );
    });

    it('card #4481: an unpack that finds every one of its hundred stage names taken is UnpackFailed at the stage step, makes no stage and leaves no sibling', () => {
      deepStrictEqual(installWithRefusingMkdir(host, `*'.stage.'*`), [
        'UnpackFailed',
        [],
        'stage',
      ]);
    });

    it('card #4481: a target that cannot be made is UnpackFailed at the stage step', () => {
      const real = path.join(path.dirname(realTar(host)), 'mkdir');
      replaceTool(host, 'mkdir', [
        'if [ "$1" = -p ]; then',
        `  case $2 in '${path.dirname(treeOf(host))}'/*) exit 1 ;; esac`,
        'fi',
        `exec '${real}' "$@"`,
      ]);
      const block = blockOf(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [
          block === 'none'
            ? block
            : [block.status, block.installFacts.unpackStep],
        ],
        [['UnpackFailed', 'stage']],
      );
    });

    it('F-0503 BR-3: a link to another folder is replaced by a link to the tree', () => {
      runScript(host, single('install'), treeParameters(host));
      rmSync(installFolder(host));
      symlinkSync(path.join(host.home, 'elsewhere'), installFolder(host));
      const facts = serverFacts(host, 'install');
      deepStrictEqual(
        [facts.installLink, readlinkSync(installFolder(host))],
        ['made', treeOf(host)],
      );
    });

    it('F-0503 BR-3: a link that already targets the tree is kept as it is', () => {
      runScript(host, single('install'), treeParameters(host));
      const before = lstatSync(installFolder(host)).ino;
      const facts = serverFacts(host, 'install');
      deepStrictEqual(
        [facts.installLink, lstatSync(installFolder(host)).ino],
        ['kept', before],
      );
    });

    it('containers-05 R5: a real, complete folder at bin/<commit> is left as it is', () => {
      runScript(host, single('install'), {
        ...parametersFor(),
        archivePath: host.archive,
      });
      const facts = serverFacts(host, 'install');
      deepStrictEqual(
        [
          facts.installLink,
          lstatSync(installFolder(host)).isDirectory(),
          lstatSync(installFolder(host)).isSymbolicLink(),
        ],
        ['realFolder', true, false],
      );
    });

    it('F-0503 AC-1: a start in a new container on a complete tree makes the link first and reads no archive', () => {
      runScript(host, single('install'), treeParameters(host));
      rmSync(installFolder(host));
      recordingTar(host);
      const parameters = treeParameters(host);
      const status = statusOf(host, 'start', parameters);
      deepStrictEqual(
        [
          status,
          readlinkSync(installFolder(host)),
          callsOf(host).filter(call => call.startsWith('tar')),
        ],
        ['Ok', treeOf(host), []],
      );
    });

    it('containers-05 R6: neither the install nor the start writes a lock file into the shared tree', () => {
      runScript(host, single('install'), treeParameters(host));
      const afterInstall = entries(treeOf(host));
      statusOf(host, 'start');
      deepStrictEqual(
        [afterInstall, entries(treeOf(host))],
        [
          ['bin', 'files', 'product.json'],
          ['bin', 'files', 'product.json'],
        ],
      );
    });

    it('containers-05 R8: the cleanup removes the links of other commits and never their trees', () => {
      const others = ['a'.repeat(40), 'b'.repeat(40)];
      mkdirSync(path.join(host.home, '.server-data', 'bin'), {recursive: true});
      for (const commit of others) {
        completeServer(treeOf(host, commit));
        symlinkSync(
          treeOf(host, commit),
          path.join(host.home, '.server-data', 'bin', commit),
        );
      }
      const parameters = treeParameters(host);
      parameters.cleanup = {kind: 'onlyCurrentKeepLeftovers'};
      runScript(host, single('cleanup'), parameters);
      deepStrictEqual(
        [
          entries(path.join(host.home, '.server-data', 'bin')),
          others.map(commit => entries(treeOf(host, commit))),
        ],
        [[], [['bin'], ['bin']]],
      );
    });

    it('F-0503 BR-4: the probe reports whether the tree is complete', () => {
      const before = serverFacts(host, 'probe').treeComplete;
      runScript(host, single('install'), treeParameters(host));
      deepStrictEqual(
        [before, serverFacts(host, 'probe').treeComplete],
        ['no', 'yes'],
      );
    });
  },
);

describe('the scripts of a server without a tree (card containers-05)', () => {
  const NO_TREE_NAMES = [
    'ensure_install_link',
    'install_tree',
    'server.treeComplete',
    'server.treeInstalled',
    'server.installLink',
  ];

  for (const step of ['probe', 'install', 'start', 'cleanup'] as const) {
    it(`containers-05 R1: the ${step} script of an install in the data folder names no tree, apart from the two lines of the parameter`, () => {
      const text = scriptFor(single(step), 'posixShell', parametersFor());
      deepStrictEqual(
        [
          NO_TREE_NAMES.filter(name => text.includes(name)),
          text.split('\n').filter(line => line.includes('INSTALL_TREE')),
        ],
        [
          [],
          [
            "INSTALL_TREE=''",
            '[ -z "$INSTALL_TREE" ] || LOCK_IN_TEMPORARY=yes',
          ],
        ],
      );
    });
  }

  for (const [forceDisableUserEnv, count] of [
    [true, 1],
    [false, 0],
  ] as const) {
    it(`#737: the start script of forceDisableUserEnv ${String(forceDisableUserEnv)} holds the option ${String(count)} time`, () => {
      const parameters = parametersFor();
      parameters.start.forceDisableUserEnv = forceDisableUserEnv;
      const text = scriptFor(single('start'), 'posixShell', parameters);
      deepStrictEqual(
        text.split("'--force-disable-user-env'").length - 1,
        count,
      );
    });
  }

  for (const [useHostProxy, count] of [
    [true, 1],
    [false, 0],
  ] as const) {
    it(`F-0503 BR-18: the start script of useHostProxy ${String(useHostProxy)} holds the option ${String(count)} time`, () => {
      const parameters = parametersFor();
      parameters.start.useHostProxy = useHostProxy;
      const text = scriptFor(single('start'), 'posixShell', parameters);
      deepStrictEqual(text.split("'--use-host-proxy'").length - 1, count);
    });
  }

  it('card #3850: only the install of the tree alone seals and opens the tree: the install into the data folder (SSH, WSL) and the install into a tree with its link do not', () => {
    const intoTree = {
      ...parametersFor(),
      installTree: '/volume/tree',
      archivePath: '/volume/server.tar.gz',
    };
    const scripts = [
      scriptFor(single('install'), 'posixShell', parametersFor()),
      scriptFor(single('install'), 'posixShell', intoTree),
      scriptFor(single('install'), 'posixShell', {
        ...intoTree,
        treeOnly: true,
        archiveSha256: '0'.repeat(64),
      }),
    ];
    deepStrictEqual(
      scripts.map(script => script.includes('TREE_SEALED=yes')),
      [false, false, true],
    );
  });
});

/** The parameters of the install of the tree alone, with a lock of its own named `lockName`. */
function treeOnlyParameters(
  host: FakeHost,
  archive = host.archive,
  lockName = 'tree',
) {
  const parameters = treeParameters(host, archive);
  parameters.treeOnly = true;
  parameters.archiveSha256 = sha256Of(archive);
  parameters.lock.filePrefix = `${parameters.lock.filePrefix}.${lockName}`;
  return parameters;
}

/** The SHA-256 of a file, as the client gives it. */
function sha256Of(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** A copy of `archive` staged where root's transfer leaves it, which the install removes. */
function stagedCopy(host: FakeHost, archive: string): string {
  const staged = path.join(path.dirname(treeOf(host)), 'server-staged.tar.gz');
  mkdirSync(path.dirname(staged), {recursive: true});
  writeFileSync(staged, readFileSync(archive));
  return staged;
}

/** Every entry under `folder`, the folder included, but for symbolic links. */
function treeEntries(folder: string): string[] {
  return [
    folder,
    ...readdirSync(folder, {recursive: true, encoding: 'utf8'}).map(entry =>
      path.join(folder, entry),
    ),
  ].filter(entry => !lstatSync(entry).isSymbolicLink());
}

/** An archive whose server folder, launcher and files are open to every user to write. */
function openArchive(host: FakeHost): string {
  const source = path.join(host.home, 'open-source');
  const server = path.join(source, 'server');
  mkdirSync(path.join(server, 'bin'), {recursive: true});
  writeFileSync(path.join(server, LAUNCHER), '#!/bin/sh\n');
  writeFileSync(
    path.join(server, 'product.json'),
    `{\n  "commit": "${COMMIT}"\n}\n`,
  );
  for (const entry of [server, path.join(server, 'bin')]) {
    chmodSync(entry, 0o777);
  }
  chmodSync(path.join(server, LAUNCHER), 0o777);
  chmodSync(path.join(server, 'product.json'), 0o666);
  const archive = path.join(path.dirname(host.home), 'open.tar.gz');
  spawnSync('tar', ['-czf', archive, '-C', source, 'server']);
  rmSync(source, {recursive: true});
  return archive;
}

/** An archive whose files and folders the installing user alone can read: a 0600 manifest, a 0700 folder and a 0600 file in it. */
function closedArchive(host: FakeHost, linkTarget?: string): string {
  const source = path.join(host.home, 'closed-source');
  const server = path.join(source, 'server');
  mkdirSync(path.join(server, 'bin'), {recursive: true});
  mkdirSync(path.join(server, 'extensions', 'demo'), {recursive: true});
  mkdirSync(path.join(server, 'extensions', 'private'), {recursive: true});
  writeFileSync(path.join(server, LAUNCHER), '#!/bin/sh\n');
  writeFileSync(
    path.join(server, 'product.json'),
    `{\n  "commit": "${COMMIT}"\n}\n`,
  );
  writeFileSync(path.join(server, 'extensions', 'demo', 'package.json'), '{}');
  writeFileSync(
    path.join(server, 'extensions', 'private', 'package.json'),
    '{}',
  );
  chmodSync(path.join(server, LAUNCHER), 0o700);
  chmodSync(path.join(server, 'extensions', 'demo', 'package.json'), 0o600);
  chmodSync(path.join(server, 'extensions', 'private', 'package.json'), 0o600);
  chmodSync(path.join(server, 'extensions', 'private'), 0o700);
  if (linkTarget !== undefined) {
    symlinkSync(linkTarget, path.join(server, 'extensions', 'outside.json'));
  }
  const archive = path.join(path.dirname(host.home), 'closed.tar.gz');
  spawnSync('tar', ['-czf', archive, '-C', source, 'server']);
  rmSync(source, {recursive: true});
  return archive;
}

describeHostScriptRuns('the install of the tree alone (card #3604)', () => {
  let host: FakeHost;

  beforeEach(() => {
    host = fakeHost();
  });

  it('F-0419 AC-37: the tree is installed complete, and the home is left without a data folder, a link or a lock', () => {
    const facts = serverFacts(host, 'install', treeOnlyParameters(host));
    deepStrictEqual(
      [
        facts.treeInstalled,
        facts.installDir,
        existsSync(path.join(treeOf(host), LAUNCHER)),
        entries(host.home),
      ],
      ['yes', treeOf(host), true, ['volume']],
    );
  });

  it('F-0419 AC-37: every file of the tree is the installing user’s and writable by no other user, whatever modes the archive gives', () => {
    const parameters = treeOnlyParameters(host, openArchive(host));
    const status = blockOf(host, single('install'), parameters, {
      rewriteScript: script => `umask 000\n${script}`,
    });
    const open = treeEntries(treeOf(host)).filter(entry => {
      const facts = statSync(entry);
      return facts.uid !== process.getuid?.() || (facts.mode & 0o022) !== 0;
    });
    deepStrictEqual(
      [status === 'none' ? status : status.status, open],
      ['Ok', []],
    );
  });

  it('card #3850: every file of the tree is readable by every user and every folder searchable, whatever modes the archive gives, so a server run by another user reads its built-in extensions', () => {
    const parameters = treeOnlyParameters(host, closedArchive(host));
    const status = blockOf(host, single('install'), parameters, {
      rewriteScript: script => `umask 077\n${script}`,
    });
    const closed = treeEntries(treeOf(host)).filter(entry => {
      const mode = statSync(entry).mode;
      return statSync(entry).isDirectory()
        ? (mode & 0o005) !== 0o005
        : (mode & 0o004) === 0;
    });
    deepStrictEqual(
      [status === 'none' ? status : status.status, closed],
      ['Ok', []],
    );
  });

  it('card #3850: the read and search permission is added to the modes the archive gives and takes none away: a launcher the archive made executable stays executable for its owner', () => {
    const parameters = treeOnlyParameters(host, closedArchive(host));
    blockOf(host, single('install'), parameters);
    const modes = [
      path.join('bin', 'launcher'),
      path.join('extensions', 'demo', 'package.json'),
      path.join('extensions', 'private'),
    ].map(entry => statSync(path.join(treeOf(host), entry)).mode & 0o777);
    deepStrictEqual(
      modes.map(mode => mode.toString(8)),
      ['755', '644', '755'],
    );
  });

  it('card #3850: a link in the tree and the file it names outside the tree are left as they are', () => {
    const outside = path.join(path.dirname(host.home), 'outside.json');
    writeFileSync(outside, '{}');
    chmodSync(outside, 0o600);
    const archive = closedArchive(host, outside);
    blockOf(host, single('install'), treeOnlyParameters(host, archive));
    const link = path.join(treeOf(host), 'extensions', 'outside.json');
    deepStrictEqual(
      [
        lstatSync(link).isSymbolicLink(),
        readlinkSync(link),
        (statSync(outside).mode & 0o777).toString(8),
      ],
      [true, outside, '600'],
    );
  });

  it('F-0503 BR-6: two installs of one commit at once, as two containers on one volume, both end Ok with one complete tree and no sibling', () => {
    const scripts = ['first', 'second'].map(name => {
      const file = path.join(path.dirname(host.home), `${name}.sh`);
      writeFileSync(
        file,
        scriptFor(
          single('install'),
          'posixShell',
          treeOnlyParameters(host, host.archive, name),
        ),
      );
      return file;
    });
    const together = scripts.map(file => `sh '${file}' >'${file}.out' &`);
    spawnSync('/bin/sh', ['-c', `${together.join(' ')} wait`], {
      env: host.environment,
    });
    const statuses = scripts.map(file => {
      const parsed = parseResult(
        readFileSync(`${file}.out`, 'utf8').split('\n'),
      );
      return 'block' in parsed ? parsed.block.status : 'none';
    });
    deepStrictEqual(
      [
        statuses,
        existsSync(path.join(treeOf(host), LAUNCHER)),
        entries(path.dirname(treeOf(host))),
      ],
      [['Ok', 'Ok'], true, [COMMIT]],
    );
  });

  it('#3700: a staged archive with the client’s hash is unpacked and then removed', () => {
    const staged = stagedCopy(host, host.archive);
    const parameters = {
      ...treeOnlyParameters(host, staged),
      archiveSha256: sha256Of(host.archive),
      removeArchive: true,
    };
    deepStrictEqual(
      [
        statusOf(host, 'install', parameters),
        existsSync(path.join(treeOf(host), LAUNCHER)),
        existsSync(staged),
      ],
      ['Ok', true, false],
    );
  });

  it('#3700: an archive swapped after the client hashed it, one with another hash, and one given no hash are each refused, name no tree, and are removed', () => {
    const outcomes = [];
    for (const shape of ['swapped', 'other', 'none'] as const) {
      const staged = stagedCopy(
        host,
        shape === 'swapped' ? openArchive(host) : host.archive,
      );
      const parameters = {
        ...treeOnlyParameters(host, staged),
        archiveSha256:
          shape === 'none'
            ? ''
            : shape === 'other'
              ? 'f'.repeat(64)
              : sha256Of(host.archive),
        removeArchive: true,
      };
      outcomes.push([
        statusOf(host, 'install', parameters),
        existsSync(treeOf(host)),
        existsSync(staged),
      ]);
    }
    deepStrictEqual(outcomes, [
      ['UnpackFailed', false, false],
      ['UnpackFailed', false, false],
      ['UnpackFailed', false, false],
    ]);
  });

  it('F-0503 7.E2 (card #4322): an archive whose hash is not the client hash fails at the archiveCheck step, with the free space', () => {
    const parameters = {
      ...treeOnlyParameters(host),
      archiveSha256: 'f'.repeat(64),
    };
    const block = blockOf(host, single('install'), parameters);
    deepStrictEqual(
      [
        block === 'none'
          ? block
          : [
              block.status,
              block.installFacts.unpackStep,
              isFreeSpace(block.installFacts.unpackFree),
            ],
      ],
      [['UnpackFailed', 'archiveCheck', true]],
    );
  });

  it('#3700: a tree-only install given no hash on a host with no sha256sum unpacks nothing, though both read as empty', () => {
    rmSync(path.join(host.tools, 'sha256sum'));
    const staged = stagedCopy(host, host.archive);
    deepStrictEqual(
      [
        statusOf(host, 'install', {
          ...treeOnlyParameters(host, staged),
          archiveSha256: '',
          removeArchive: true,
        }),
        existsSync(treeOf(host)),
      ],
      ['UnpackFailed', false],
    );
  });

  it('#3700: a host with no sha256sum unpacks no tree-only archive', () => {
    rmSync(path.join(host.tools, 'sha256sum'));
    deepStrictEqual(
      [
        statusOf(host, 'install', treeOnlyParameters(host)),
        existsSync(treeOf(host)),
      ],
      ['UnpackFailed', false],
    );
  });

  it('F-0503 BR-6: a tree whose owners cannot be set is UnpackFailed and removes its sibling', () => {
    replaceTool(host, 'chown', ['exit 1']);
    deepStrictEqual(
      [
        statusOf(host, 'install', treeOnlyParameters(host)),
        entries(path.dirname(treeOf(host))),
      ],
      ['UnpackFailed', []],
    );
  });

  it('F-0503 7.E2 (card #4322): a seal whose chown is denied names the seal step and the denial, with the free space', () => {
    replaceTool(host, 'chown', ['printf "chown: denied\\n" >&2', 'exit 1']);
    const block = blockOf(host, single('install'), treeOnlyParameters(host));
    deepStrictEqual(
      [
        block === 'none'
          ? block
          : [
              block.status,
              block.installFacts.unpackStep,
              block.installFacts.unpackError,
              isFreeSpace(block.installFacts.unpackFree),
            ],
      ],
      [['UnpackFailed', 'seal', 'chown: denied', true]],
    );
  });

  it('F-0503 BR-6: an archive that does not unpack is UnpackFailed, names no tree and leaves the home empty', () => {
    const broken = path.join(path.dirname(host.home), 'broken.tar.gz');
    writeFileSync(broken, 'not an archive');
    deepStrictEqual(
      [
        statusOf(host, 'install', treeOnlyParameters(host, broken)),
        existsSync(treeOf(host)),
        entries(host.home),
      ],
      ['UnpackFailed', false, ['volume']],
    );
  });
});
