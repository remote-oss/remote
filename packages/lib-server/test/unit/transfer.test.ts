import {deepStrictEqual, rejects} from 'node:assert';
import path from 'node:path';
import type {ChannelFailure} from 'lib-host';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {RedirectRule} from 'lib-product';
import {
  RecordingChannel,
  type CopyAnswer,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {
  type ArchiveCache,
  type KeptArchiveHashes,
  type DownloadBounds,
  type DownloadPlan,
  type DownloadRequest,
  type DownloadResult,
  type HostLockLoop,
  PROGRESS_PREFIX,
  RESULT_BEGIN,
  RESULT_END,
  stepwiseTransfer,
  transfer,
  type TransferOutcome,
  type TransferPhase,
  type Verification,
} from '../../src/index.ts';
import {parametersFor} from './fake-host.ts';

const ADDRESS = 'https://download.example.invalid/server.tar.gz';

const SOURCE_ONLY: RedirectRule = {
  kind: 'hosts',
  hosts: ['download.example.invalid'],
};

const CLIENT_FOLDER = '/client/tmp';

const HOST_FOLDER = '/host/tmp';

const INSTALL_FOLDER =
  '/home/user/.server-data/bin/abc1230000000000000000000000000000000000';

const TOKEN = 'token1';

const ARCHIVE_NAME = `server-abc1230000000000000000000000000000000000-1700000000000-${TOKEN}.tar.gz`;

const LOCAL_FILE = path.join(CLIENT_FOLDER, `download-${ARCHIVE_NAME}`);

const REMOTE_COPY = `${HOST_FOLDER}/${ARCHIVE_NAME}`;

const IN_PLACE = '/mnt/client/server.tar.gz';

const NEVER_CANCELLED = new AbortController().signal;

/** Short, so that a stalled channel ends a test quickly. */
const TEST_DEADLINE_MILLISECONDS = 30;

const DOWNLOADED: DownloadResult = {
  kind: 'downloaded',
  facts: {},
  finalAddress: ADDRESS,
};

/** An answer that never ends, as a stalled channel gives. */
const STALLED: ScriptAnswer = {
  interpreter: 'posixShell',
  matches: () => true,
  lines: [],
  ending: {kind: 'holdUntilCancelled'},
};

const BOUNDS = {
  deadlineMilliseconds: 30_000,
  stallMilliseconds: 5000,
  maximumBytes: 1_000_000,
};

const KEPT =
  '/client/cache/abc1230000000000000000000000000000000000/server.tar.gz';

const TEMPORARY = `${KEPT}_1700000000000-${TOKEN}`;

/** The hashes of a store that has recorded the empty digest, which the stand-in files give every file, for the kept archive. */
const KEPT_HASHES: KeptArchiveHashes = {
  read: () => '',
  record: () => Promise.resolve(),
};

/** A store of hashes that starts with `recorded` and notes each record it is given. */
function hashesRecording(recorded: Record<string, string>): {
  hashes: KeptArchiveHashes;
  records: string[];
} {
  const records: string[] = [];
  return {
    records,
    hashes: {
      read: archivePath => recorded[archivePath],
      record: (archivePath, sha256) => {
        records.push(`${archivePath} ${sha256}`);
        return Promise.resolve();
      },
    },
  };
}

const CHANNEL_CLOSED: ChannelFailure = {
  kind: 'channelClosed',
  detail: 'Connection closed.',
};

function block(status: string, ...facts: string[]): string[] {
  return [RESULT_BEGIN, `status=${status}`, ...facts, RESULT_END];
}

const INSTALLED = block(
  'Ok',
  `server.installDir=${INSTALL_FOLDER}`,
  'timing.install=5',
);

function plan(overrides: Partial<DownloadPlan> = {}): DownloadPlan {
  return {
    kind: 'download',
    where: 'host',
    clientFallback: false,
    address: ADDRESS,
    redirect: SOURCE_ONLY,
    installFolder: INSTALL_FOLDER,
    installTree: '',
    dataFolder: '/home/user/.server-data',
    launcher: 'bin/launcher',
    lockPlace: INSTALL_FOLDER,
    notes: [],
    ...overrides,
  };
}

function answering(output: readonly string[]): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: () => true,
    lines: output,
    ending: {kind: 'exit', status: 0},
  };
}

/** The loop that runs the step once. */
function runOnce(step: Parameters<HostLockLoop>[0]): ReturnType<HostLockLoop> {
  return step();
}

/** What a run of the transfer leaves to look at. */
interface TransferRun {
  outcome: TransferOutcome;
  phases: TransferPhase[];
  channel: RecordingChannel;
  downloads: DownloadRequest[];
  removed: string[];
  /** The renames of the client files, as `from -> to`. */
  renames: string[];
  /** The log lines of the transfer, as `level message`. */
  logLines: string[];
  /** How many times the transfer read the netrc. */
  netrcReads: number;
}

/** What a run is set up with: each install run's output in order, and how the client side behaves. */
interface Setup {
  plan?: Partial<DownloadPlan>;
  installs?: ReadonlyArray<readonly string[]>;
  /** Scripted answers that replace the install outputs. */
  answers?: readonly ScriptAnswer[];
  downloadResults?: readonly DownloadResult[];
  percents?: readonly number[];
  inPlace?: boolean;
  copies?: readonly CopyAnswer[];
  lockLoop?: HostLockLoop;
  cancellation?: AbortSignal;
  /** Makes the download port throw instead of answering. */
  downloadRejects?: boolean;
  /** Makes deleting a client file fail. */
  removeRejects?: boolean;
  cache?: ArchiveCache;
  token?: string;
  /** Replaces the commit of the script parameters. */
  commit?: string;
  /** Makes the install a tree-only one into a tree. */
  treeOnly?: boolean;
  bounds?: DownloadBounds;
  /** Makes the download port take the request and never answer. */
  downloadNever?: boolean;
  verification?: readonly Verification[];
  /** The client files that exist before the transfer. */
  existing?: readonly string[];
  /** A client file that exists once the transfer has renamed something, as when another window renamed first. */
  appearsAfterRename?: string;
  /** The sizes and SHA-256 digests the client files have. */
  sizes?: Readonly<Record<string, number>>;
  digests?: Readonly<Record<string, string>>;
  /** How a rename of a client file ends; it succeeds when absent. */
  renameResult?: {kind: 'renamed'} | {kind: 'failed'; detail: string};
  /** Collects the deleted client files even when the transfer throws. */
  removed?: string[];
  /** The text of the client's netrc, or the error reading it throws; there is no file when absent. */
  netrc?: string | Error;
  /** Whether the program the archive is copied with can be started; the transfer is not asked when absent. */
  copyAvailable?: boolean;
  /** The stall bound of the copy in milliseconds; the copy has none when absent. */
  copyStall?: number;
  /** Makes the host Windows, so that a look at a file's size is a PowerShell script. */
  windows?: boolean;
  /** Tells the transfer that the channel's shell lives as long as the session. */
  sessionLock?: boolean;
  /** The user's archive of a manual bootstrap. */
  bootstrapArchive?: string;
  /** Runs the stepwise install instead of the single-script one. */
  stepwise?: boolean;
  /** Paths where an entry that is not a file is, such as a folder. */
  entries?: string[];
  /** How staging that archive ends; it fails when absent. */
  staged?: {kind: 'staged'; archive: string} | {kind: 'failed'; detail: string};
}

async function runTransfer(setup: Setup = {}): Promise<TransferRun> {
  const channel = new RecordingChannel({
    identity: 'host',
    platformHint: setup.windows === true ? 'windows' : 'linux',
    scripts: setup.answers ?? (setup.installs ?? [INSTALLED]).map(answering),
    copies: setup.copies ?? [{matches: () => true, ending: {kind: 'copied'}}],
    localFiles: new Map(
      setup.stepwise === true ? [[LOCAL_FILE, new Uint8Array()]] : [],
    ),
    hostPaths: new Map(
      setup.inPlace === true
        ? [[setup.cache?.kind === 'kept' ? KEPT : LOCAL_FILE, IN_PLACE]]
        : [],
    ),
  });
  const phases: TransferPhase[] = [];
  const downloads: DownloadRequest[] = [];
  const removed = setup.removed ?? [];
  const renames: string[] = [];
  const sink = new MemorySink();
  const results = [...(setup.downloadResults ?? [DOWNLOADED])];
  let netrcReads = 0;
  const outcome = await (setup.stepwise === true ? stepwiseTransfer : transfer)(
    {
      plan: plan(setup.plan),
      parameters: {
        ...parametersFor(),
        ...(setup.commit === undefined ? {} : {commit: setup.commit}),
        ...(setup.treeOnly === true
          ? {installTree: '/v/bin/linux-x64/abc', treeOnly: true}
          : {}),
      },
      clientFolder: CLIENT_FOLDER,
      downloadBounds: setup.bounds ?? BOUNDS,
      ...(setup.copyStall === undefined
        ? {}
        : {copyStallMilliseconds: setup.copyStall}),
      temporaryToken: setup.token ?? TOKEN,
      cache: setup.cache ?? {kind: 'none'},
      verification: setup.verification ?? ['none'],
      hostFolder: HOST_FOLDER,
      ...(setup.bootstrapArchive === undefined
        ? {}
        : {bootstrapArchive: setup.bootstrapArchive}),
      cancellation: setup.cancellation ?? NEVER_CANCELLED,
      discardDeadlineMilliseconds: TEST_DEADLINE_MILLISECONDS,
    },
    {
      channel,
      credentials: {
        readNetrc: () => {
          netrcReads += 1;
          return setup.netrc instanceof Error
            ? Promise.reject(setup.netrc)
            : Promise.resolve(setup.netrc);
        },
      },
      download: {
        relay: () => Promise.reject(new Error('not relayed')),
        download: request => {
          downloads.push(request);
          if (setup.downloadNever === true) {
            return new Promise<DownloadResult>(() => undefined);
          }
          if (setup.downloadRejects === true) {
            return Promise.reject(new Error('port crashed'));
          }
          for (const percent of setup.percents ?? []) {
            request.onPercent(percent);
          }
          return Promise.resolve(results.shift() ?? DOWNLOADED);
        },
      },
      files: {
        remove: file => {
          removed.push(file);
          return setup.removeRejects === true
            ? Promise.reject(new Error('file is busy'))
            : Promise.resolve();
        },
        exists: file =>
          Promise.resolve(
            (setup.existing?.includes(file) ?? false) ||
              (renames.length > 0 && setup.appearsAfterRename === file),
          ),
        entryExists: file =>
          Promise.resolve(
            (setup.existing?.includes(file) ?? false) ||
              (setup.entries?.includes(file) ?? false),
          ),
        size: file => Promise.resolve(setup.sizes?.[file] ?? 0),
        sha256: file => Promise.resolve(setup.digests?.[file] ?? ''),
        stage: () =>
          Promise.resolve(
            setup.staged ?? {kind: 'failed', detail: 'nothing is staged here'},
          ),
        rename: (source, destination) => {
          renames.push(`${source} -> ${destination}`);
          return Promise.resolve(setup.renameResult ?? {kind: 'renamed'});
        },
      },
      lockLoop: setup.lockLoop ?? runOnce,
      ...(setup.sessionLock === undefined
        ? {}
        : {sessionLock: setup.sessionLock}),
      ...(setup.copyAvailable === undefined
        ? {}
        : {copyAvailable: () => Promise.resolve(setup.copyAvailable === true)}),
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      onPhase: phase => {
        phases.push(phase);
      },
    },
  );
  return {
    outcome,
    phases,
    channel,
    downloads,
    removed,
    renames,
    logLines: sink.lines.map(line => `${line.level} ${line.message}`),
    netrcReads,
  };
}

/** The text of every script the channel ran, in order. */
function scriptsOf(channel: RecordingChannel): string[] {
  return channel.calls.flatMap(call =>
    call.operation === 'runScript' ? [call.request.script] : [],
  );
}

/** The install scripts, which hold the lock functions the discard script lacks. */
function installsOf(channel: RecordingChannel): string[] {
  return scriptsOf(channel).filter(script => script.includes('lock_take'));
}

/** The scripts that only delete a copied archive. */
function discardsOf(channel: RecordingChannel): string[] {
  return scriptsOf(channel).filter(script => !script.includes('lock_take'));
}

/** The files the channel was asked to copy, as `local -> remote`. */
function copiesOf(channel: RecordingChannel): string[] {
  return channel.calls.flatMap(call =>
    call.operation === 'copyToHost'
      ? [`${call.request.localFile} -> ${call.request.remotePath}`]
      : [],
  );
}

function failureOf(outcome: TransferOutcome): unknown {
  return outcome.kind === 'failed' ? outcome.failure : outcome;
}

const FALLBACK = {clientFallback: true} as const;

/** The copies of a run whose copy ends in this failure. */
function copiesFailing(failure: ChannelFailure): CopyAnswer[] {
  return [{matches: () => true, ending: {kind: 'fail', failure}}];
}

/** A lock loop's answer after three attempts that all met a held lock. */
const EXHAUSTED = {
  kind: 'retriesExhausted' as const,
  last: {kind: 'noResultBlock' as const, exitStatus: 0},
  attempts: 3,
};

describe('a download on the host (F-2403, F-2405.BR-2)', () => {
  it('F-2403: the host downloads and unpacks the archive, and the install folder is reported', async () => {
    deepStrictEqual((await runTransfer()).outcome, {
      kind: 'transferred',
      installFolder: INSTALL_FOLDER,
    });
  });

  /** The answer of a host that takes a `flock` lock for the session, to the run that asks where the lock is. */
  const FLOCK_PLACE: ScriptAnswer = {
    interpreter: 'posixShell',
    matches: script => script.includes('lock-path='),
    lines: ['lock-method=flock', 'lock-path=/tmp/vscode-lock.user.abc123'],
    ending: {kind: 'exit', status: 0},
  };

  /** The install's block when the script took the lock, as it reports it. */
  const INSTALLED_HOLDING = block(
    'Ok',
    `server.installDir=${INSTALL_FOLDER}`,
    'timing.install=5',
    'server.lockHeld=yes',
  );

  /** The scripted answers of an install over a session: the lock place, then the install's output, then the release. */
  function overSession(
    install: ScriptAnswer['ending'] | readonly string[],
  ): ScriptAnswer[] {
    return [
      FLOCK_PLACE,
      {
        interpreter: 'posixShell',
        matches: script => script.includes('lock_take'),
        lines: Array.isArray(install) ? install : [],
        ending: Array.isArray(install)
          ? {kind: 'exit', status: 0}
          : (install as ScriptAnswer['ending']),
      },
      {...answering([]), matches: script => script === ':'},
    ];
  }

  const LOCK_OPEN = {path: '/tmp/vscode-lock.user.abc123', action: 'open'};
  const LOCK_RELEASE = {
    path: '/tmp/vscode-lock.user.abc123',
    action: 'release',
  };

  it('F-2408 BR-4: an install over a caller whose shell lives as long as the session asks the host where the lock is, runs with that session lock open, and keeps it when the script took the lock', async () => {
    const {channel, outcome} = await runTransfer({
      sessionLock: true,
      answers: overSession(INSTALLED_HOLDING),
    });
    deepStrictEqual(
      [outcome.kind, channel.sessionLocks()],
      ['transferred', [LOCK_OPEN]],
    );
  });

  it('F-2402 AC-26, F-2408 BR-4: an install that found the server installed took no lock, so the session gives up what the shell made', async () => {
    const {channel, outcome} = await runTransfer({
      sessionLock: true,
      answers: overSession(INSTALLED),
    });
    deepStrictEqual(
      [outcome.kind, channel.sessionLocks()],
      ['transferred', [LOCK_OPEN, LOCK_RELEASE]],
    );
  });

  it('F-2402 AC-26, F-2408 BR-4: an install that ends in a failure gives the session lock up', async () => {
    const {channel, outcome} = await runTransfer({
      sessionLock: true,
      answers: overSession(block('CreateInstallDirFailed')),
    });
    deepStrictEqual(
      [outcome.kind, channel.sessionLocks()],
      ['failed', [LOCK_OPEN, LOCK_RELEASE]],
    );
  });

  it('F-2402 AC-26, F-2408 BR-4: an install whose run the channel lost, as a cancelled one is, gives the session lock up', async () => {
    const {channel, outcome} = await runTransfer({
      sessionLock: true,
      answers: overSession({kind: 'fail', failure: CHANNEL_CLOSED}),
    });
    deepStrictEqual(
      [outcome.kind, channel.sessionLocks()],
      ['failed', [LOCK_OPEN, LOCK_RELEASE]],
    );
  });

  it('F-2403: the install folder comes from the plan when the script reports none', async () => {
    const {outcome} = await runTransfer({
      installs: [block('Ok', 'timing.install=5')],
    });
    deepStrictEqual(outcome, {
      kind: 'transferred',
      installFolder: INSTALL_FOLDER,
    });
  });

  it('F-3902 AC-16: an install whose block carries the identity facts logs one line naming the source, both commits and the risk', async () => {
    const {logLines} = await runTransfer({
      installs: [
        block(
          'Ok',
          `server.installDir=${INSTALL_FOLDER}`,
          'server.identityFrom=1234567890abcdef1234567890abcdef12345678',
          'server.identityTo=abc1230000000000000000000000000000000000',
        ),
      ],
    });
    deepStrictEqual(logLines, [
      `info The server from ${ADDRESS} was built for commit 1234567890abcdef1234567890abcdef12345678; its identity now reads abc1230000000000000000000000000000000000. Whether the two builds work together beyond the handshake is your risk.`,
    ]);
  });

  it('F-3902 AC-16: an install without the identity facts logs no such line', async () => {
    const {logLines} = await runTransfer({installs: [INSTALLED]});
    deepStrictEqual(
      logLines.filter(line => line.includes('was built for commit')),
      [],
    );
  });

  it('F-0419 BR-17: a step that found the server installed under the lock, timing no unpack, is reported as installed by another', async () => {
    const {outcome} = await runTransfer({
      installs: [block('Ok', `server.installDir=${INSTALL_FOLDER}`)],
    });
    deepStrictEqual(outcome, {
      kind: 'transferred',
      installFolder: INSTALL_FOLDER,
      installedByAnother: true,
    });
  });

  it('F-0419 BR-17: a tree install says itself whether it installed the tree', async () => {
    const outcomes = await Promise.all(
      ['yes', 'no'].map(
        async installed =>
          (
            await runTransfer({
              installs: [
                block(
                  'Ok',
                  `server.installDir=${INSTALL_FOLDER}`,
                  `server.treeInstalled=${installed}`,
                ),
              ],
            })
          ).outcome,
      ),
    );
    deepStrictEqual(outcomes, [
      {kind: 'transferred', installFolder: INSTALL_FOLDER},
      {
        kind: 'transferred',
        installFolder: INSTALL_FOLDER,
        installedByAnother: true,
      },
    ]);
  });

  it('F-2405.AC-2: a host that downloads needs no client download', async () => {
    deepStrictEqual((await runTransfer({plan: FALLBACK})).downloads, []);
  });

  it('F-2405.AC-2: the phases of a host download are downloading only', async () => {
    deepStrictEqual((await runTransfer()).phases, [{kind: 'downloading'}]);
  });

  /** A host install whose script reports `download 50`, then `unpack 10` and `unpack 100`, then its block. */
  const REPORTING = [
    `${PROGRESS_PREFIX} download 50`,
    `${PROGRESS_PREFIX} unpack 10`,
    `${PROGRESS_PREFIX} unpack 100`,
    ...INSTALLED,
  ];

  it('F-2304 AC-11: a host download reports the install stage when the unpack starts', async () => {
    deepStrictEqual((await runTransfer({installs: [REPORTING]})).phases, [
      {kind: 'downloading'},
      {kind: 'progress', step: 'download', percent: 50},
      {kind: 'installing'},
      {kind: 'progress', step: 'unpack', percent: 10},
      {kind: 'progress', step: 'unpack', percent: 100},
    ]);
  });

  it('F-3902.6: the script gets the plan address as the archive URL', async () => {
    const {channel} = await runTransfer();
    deepStrictEqual(
      scriptsOf(channel).map(script =>
        script.includes(`ARCHIVE_URL='${ADDRESS}'`),
      ),
      [true],
    );
  });

  it('F-3902.6: the host script keeps no archive path and removes nothing', async () => {
    const {channel} = await runTransfer();
    deepStrictEqual(
      scriptsOf(channel).map(
        script =>
          script.includes("ARCHIVE_PATH=''") &&
          script.includes("ARCHIVE_REMOVE='no'"),
      ),
      [true],
    );
  });

  it('F-2403: the unpack percentages of the script become progress phases', async () => {
    const {phases} = await runTransfer({
      installs: [
        [
          'remote-oss-server-progress unpack 50',
          'remote-oss-server-progress unpack 100',
          ...INSTALLED,
        ],
      ],
    });
    deepStrictEqual(phases.slice(2), [
      {kind: 'progress', step: 'unpack', percent: 50},
      {kind: 'progress', step: 'unpack', percent: 100},
    ]);
  });
});

describe('the fallback from the host to the client (F-2405.BR-2, BR-4)', () => {
  const FAILING_HOST_RUNS = [
    ['ServerDownloadFailed', 'ServerDownloadFailed'],
    ['NoDownloaderAvailable', 'NoDownloaderAvailable'],
    ['UnpackFailed', 'UnpackFailed'],
    ['CommandMissing', 'CommandMissing'],
  ] as const;
  for (const [name, status] of FAILING_HOST_RUNS) {
    it(`F-2405.BR-2: a host that answers ${name} is followed by a client download`, async () => {
      const {outcome} = await runTransfer({
        plan: FALLBACK,
        installs: [block(status), INSTALLED],
      });
      deepStrictEqual(outcome.kind, 'transferred');
    });
  }

  it('F-2402 7.E3: a host without tar fails as an unpack that names the program, with no client download under no fallback', async () => {
    const {outcome, downloads} = await runTransfer({
      installs: [block('CommandMissing', 'install.missing=tar')],
    });
    deepStrictEqual(
      [failureOf(outcome), downloads],
      [{kind: 'unpack', missing: 'tar'}, []],
    );
  });

  it('F-2402 7.E3: a host without tar under the fallback is followed by a client download, whose copy meets the same check and ends with the program named', async () => {
    const {outcome, downloads} = await runTransfer({
      plan: FALLBACK,
      installs: [
        block('CommandMissing', 'install.missing=tar'),
        block('CommandMissing', 'install.missing=tar'),
      ],
    });
    deepStrictEqual(
      [failureOf(outcome), downloads.length],
      [{kind: 'unpack', missing: 'tar'}, 1],
    );
  });

  it('F-6302 AC-5 (con3-alpine-failure): a host whose install found libstdc++ missing fails as a missing library with the host’s text, and no client download follows even under the fallback', async () => {
    const {outcome, downloads} = await runTransfer({
      plan: FALLBACK,
      installs: [
        block('LinuxPrereqs', 'server.prerequisites.1=libstdc++ is missing'),
      ],
    });
    deepStrictEqual(
      [failureOf(outcome), downloads],
      [{kind: 'hostLibraryMissing', detail: 'libstdc++ is missing'}, []],
    );
  });

  it('F-2402 7.E3: a CommandMissing block that names no program is an unpack failure that names none', async () => {
    const {outcome} = await runTransfer({
      installs: [block('CommandMissing')],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'unpack'});
  });

  it('F-0503 7.E2 (card #4322): an unpack failure maps the facts the install script wrote, and drops the ones that are not integers', async () => {
    const outcomes = await Promise.all(
      [
        block(
          'UnpackFailed',
          'install.unpackStep=extract',
          'install.unpackStatus=2',
          'install.unpackFree=18432',
          'install.unpackError=gzip: stdin: unexpected end of file',
        ),
        block(
          'UnpackFailed',
          'install.unpackStatus=abc',
          'install.unpackFree=18.5',
        ),
        block('UnpackFailed'),
      ].map(async answers =>
        failureOf((await runTransfer({installs: [answers]})).outcome),
      ),
    );
    deepStrictEqual(outcomes, [
      {
        kind: 'unpack',
        step: 'extract',
        status: 2,
        freeKilobytes: 18432,
        error: 'gzip: stdin: unexpected end of file',
      },
      {kind: 'unpack'},
      {kind: 'unpack'},
    ]);
  });

  it('F-2405.AC-1: the phases of a fallback are downloading, downloading locally, copying, installing', async () => {
    const {phases} = await runTransfer({
      plan: FALLBACK,
      installs: [block('ServerDownloadFailed'), INSTALLED],
    });
    deepStrictEqual(
      phases.map(phase => phase.kind),
      ['downloading', 'downloadingLocally', 'copying', 'installing'],
    );
  });

  it('#670 R3: a failed host download that ended on a 404 carries the status', async () => {
    const {outcome} = await runTransfer({
      installs: [block('ServerDownloadFailed', 'server.downloadStatus=404')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'downloadFailed',
      status: 404,
    });
  });

  it('#670 R3: a failed host download with no status fact carries none', async () => {
    const {outcome} = await runTransfer({
      installs: [block('ServerDownloadFailed')],
    });
    deepStrictEqual(Object.keys(failureOf(outcome) ?? {}), ['kind', 'cause']);
  });

  it('F-2405.BR-4: with no fallback a failed host download is final', async () => {
    const {outcome} = await runTransfer({
      installs: [block('ServerDownloadFailed')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'downloadFailed',
    });
  });

  it('F-2405.BR-4: with no fallback no client download happens', async () => {
    const {downloads} = await runTransfer({
      installs: [block('ServerDownloadFailed')],
    });
    deepStrictEqual(downloads, []);
  });

  it('F-2402: with no fallback a host without a downloader says so', async () => {
    const {outcome} = await runTransfer({
      installs: [block('NoDownloaderAvailable')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'noDownloader',
    });
  });

  it('F-2405.7.E9: an archive the client got and the host cannot unpack is not retried on the host', async () => {
    const {channel} = await runTransfer({
      plan: {where: 'client', clientFallback: false},
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(scriptsOf(channel).length, 1);
  });

  it('F-2405.7.E9: an archive the client got and the host cannot unpack is an unpack failure', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', clientFallback: true},
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'unpack'});
  });
});

describe('a download on the client (F-2405.BR-3, BR-5)', () => {
  const CLIENT = {where: 'client'} as const;

  it('F-3902 AC-16: the identity line names the archive the client placed on the host, not the address, and a block with only the first commit leaves the second empty', async () => {
    const {logLines} = await runTransfer({
      plan: CLIENT,
      installs: [block('Ok', 'server.identityFrom=1234')],
    });
    const line = logLines.find(each => each.includes('was built for commit'));
    deepStrictEqual(
      [
        line?.includes(ADDRESS),
        line?.includes(
          'was built for commit 1234; its identity now reads . Whether',
        ),
      ],
      [false, true],
    );
  });

  it('F-2405.BR-3: the client downloads the plan address to its temporary folder', async () => {
    const {downloads} = await runTransfer({plan: CLIENT});
    deepStrictEqual(
      downloads.map(request => [request.address, request.destination]),
      [[ADDRESS, LOCAL_FILE]],
    );
  });

  it('F-2405.BR-3: the host makes no download of its own', async () => {
    const {channel} = await runTransfer({plan: CLIENT});
    deepStrictEqual(
      scriptsOf(channel).map(script => script.includes("ARCHIVE_PATH=''")),
      [false],
    );
  });

  it('#3700: a tree-only install is given the client’s SHA-256 of the file it copied, and another install is given none', async () => {
    const digest = 'd'.repeat(64);
    const treeOnly = await runTransfer({
      plan: CLIENT,
      treeOnly: true,
      digests: {[LOCAL_FILE]: digest},
    });
    const plain = await runTransfer({
      plan: CLIENT,
      digests: {[LOCAL_FILE]: digest},
    });
    deepStrictEqual(
      [treeOnly.channel, plain.channel].map(channel =>
        installsOf(channel).map(script =>
          script.includes(`ARCHIVE_SHA256='${digest}'`),
        ),
      ),
      [[true], [false]],
    );
  });

  it('F-2405.5.0: the archive is copied to the host temporary folder', async () => {
    const {channel} = await runTransfer({plan: CLIENT});
    deepStrictEqual(copiesOf(channel), [`${LOCAL_FILE} -> ${REMOTE_COPY}`]);
  });

  it('F-2405 AC-14: a copy program that cannot start fails the transfer before the copying stage, and nothing is copied', async () => {
    const {outcome, phases, channel} = await runTransfer({
      plan: CLIENT,
      copyAvailable: false,
    });
    deepStrictEqual(
      [failureOf(outcome), phases.map(phase => phase.kind), copiesOf(channel)],
      [{kind: 'copyToolMissing'}, ['downloadingLocally'], []],
    );
  });

  it('F-2405 AC-14: a copy program that starts lets the copy go on', async () => {
    const {outcome, channel} = await runTransfer({
      plan: CLIENT,
      copyAvailable: true,
    });
    deepStrictEqual(
      [outcome.kind, copiesOf(channel)],
      ['transferred', [`${LOCAL_FILE} -> ${REMOTE_COPY}`]],
    );
  });

  it('F-2405.5.0: the install reads the copied archive and removes it', async () => {
    const {channel} = await runTransfer({plan: CLIENT});
    deepStrictEqual(
      scriptsOf(channel).map(
        script =>
          script.includes(`ARCHIVE_PATH='${REMOTE_COPY}'`) &&
          script.includes("ARCHIVE_REMOVE='yes'"),
      ),
      [true],
    );
  });

  it('F-2405.5.0: the phases are downloading locally, copying, installing', async () => {
    const {phases} = await runTransfer({plan: CLIENT});
    deepStrictEqual(
      phases.map(phase => phase.kind),
      ['downloadingLocally', 'copying', 'installing'],
    );
  });

  it('F-2405.5.0: the download percentages become progress phases', async () => {
    const {phases} = await runTransfer({plan: CLIENT, percents: [10, 100]});
    deepStrictEqual(phases.slice(1, 3), [
      {kind: 'progress', step: 'download', percent: 10},
      {kind: 'progress', step: 'download', percent: 100},
    ]);
  });

  it('F-3902.6: the client archive is deleted after a successful install', async () => {
    const {removed} = await runTransfer({plan: CLIENT});
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('F-3902.6: the client archive is deleted after a failed install', async () => {
    const {removed} = await runTransfer({
      plan: CLIENT,
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('F-3902.6: the client archive is deleted after a failed download', async () => {
    const {removed} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'failed', detail: 'Failed to fetch'}],
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('F-2405.7.E3: a failed client download on the network carries its text and the cause network', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'failed', detail: 'fetch failed'}],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'localDownload',
      cause: 'network',
      detail: 'fetch failed',
    });
  });

  it('F-2405.7.E4: a client download answered with an HTTP error carries its status', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      downloadResults: [
        {kind: 'failed', detail: 'HTTP 404', cause: 'httpStatus', status: 404},
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'localDownload',
      cause: 'httpStatus',
      detail: 'HTTP 404',
      status: 404,
    });
  });

  it('F-2405.7.E5: a client download whose file could not be written carries the cause clientFile', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      downloadResults: [
        {
          kind: 'failed',
          detail: 'EACCES: permission denied',
          cause: 'clientFile',
        },
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'localDownload',
      cause: 'clientFile',
      detail: 'EACCES: permission denied',
    });
  });

  it('F-2405.7.E3: after a failed client download nothing is copied', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'failed', detail: 'Failed to fetch'}],
    });
    deepStrictEqual(copiesOf(channel), []);
  });

  it('F-2405.7.E3: with no fallback a failed client download runs nothing on the host', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'failed', detail: 'Failed to fetch'}],
    });
    deepStrictEqual(scriptsOf(channel), []);
  });

  it('F-6301.BR-7: a failed client download falls back to a download on the host', async () => {
    const {outcome} = await runTransfer({
      plan: {...CLIENT, ...FALLBACK},
      downloadResults: [{kind: 'failed', detail: 'Failed to fetch'}],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('F-6301.BR-7: after that fallback the host script downloads from the address', async () => {
    const {channel} = await runTransfer({
      plan: {...CLIENT, ...FALLBACK},
      downloadResults: [{kind: 'failed', detail: 'Failed to fetch'}],
    });
    deepStrictEqual(
      scriptsOf(channel).map(script => script.includes("ARCHIVE_PATH=''")),
      [true],
    );
  });
});

describe('the client file read in place by the host (F-6301 6.7)', () => {
  const IN_PLACE_SETUP: Setup = {plan: {where: 'client'}, inPlace: true};

  it('F-6301.6.7: no copy is made', async () => {
    const {channel} = await runTransfer(IN_PLACE_SETUP);
    deepStrictEqual(copiesOf(channel), []);
  });

  it('F-6301.6.7: the install reads the path the host gave and keeps the file', async () => {
    const {channel} = await runTransfer(IN_PLACE_SETUP);
    deepStrictEqual(
      scriptsOf(channel).map(
        script =>
          script.includes(`ARCHIVE_PATH='${IN_PLACE}'`) &&
          script.includes("ARCHIVE_REMOVE='no'"),
      ),
      [true],
    );
  });

  it('F-6301.6.7: the phases have no copying', async () => {
    const {phases} = await runTransfer(IN_PLACE_SETUP);
    deepStrictEqual(
      phases.map(phase => phase.kind),
      ['downloadingLocally', 'installing'],
    );
  });

  it('F-6301.6.7: the client file is still deleted when the transfer ends', async () => {
    const {removed} = await runTransfer(IN_PLACE_SETUP);
    deepStrictEqual(removed, [LOCAL_FILE]);
  });
});

describe('failures of the copy and the install (V4)', () => {
  const CLIENT = {where: 'client'} as const;

  function copyFailing(failure: ChannelFailure): Setup {
    return {plan: CLIENT, copies: copiesFailing(failure)};
  }

  const COPY_FAILURE: ChannelFailure = {
    kind: 'copyToolMissing',
    detail: 'scp: not found',
  };

  it('V4: a failed copy carries the failure of the channel', async () => {
    const {outcome} = await runTransfer(copyFailing(COPY_FAILURE));
    deepStrictEqual(failureOf(outcome), {kind: 'copy', failure: COPY_FAILURE});
  });

  it('V4: a cancelled copy is a cancellation', async () => {
    const {outcome} = await runTransfer(
      copyFailing({kind: 'cancelled', detail: 'stopped'}),
    );
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });

  it('F-2405 AC-16 (ruling-1607-no-marker): a copy that did not complete starts no install, so an archive that is missing after its copy cannot be installed from', async () => {
    const {channel, outcome} = await runTransfer(copyFailing(COPY_FAILURE));
    deepStrictEqual(
      {failure: failureOf(outcome), installs: installsOf(channel)},
      {failure: {kind: 'copy', failure: COPY_FAILURE}, installs: []},
    );
  });

  it('V4: a cancelled client download is a cancellation', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'cancelled'}],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });

  it('V4: a cancelled download does not fall back to the host', async () => {
    const {channel} = await runTransfer({
      plan: {...CLIENT, ...FALLBACK},
      downloadResults: [{kind: 'cancelled'}],
    });
    deepStrictEqual(scriptsOf(channel), []);
  });

  it('V4: a cancelled install run is a cancellation', async () => {
    const controller = new AbortController();
    controller.abort(new Error('window closed'));
    const {outcome} = await runTransfer({cancellation: controller.signal});
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });

  it('V4: a closed channel is a channel failure', async () => {
    const {outcome} = await runTransfer({
      answers: [
        {
          interpreter: 'posixShell',
          matches: () => true,
          lines: [],
          ending: {kind: 'fail', failure: CHANNEL_CLOSED},
        },
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'channelFailed',
      failure: CHANNEL_CLOSED,
    });
  });

  it('V4: an output with no result block is a failure of that name', async () => {
    const {outcome} = await runTransfer({installs: [['no block here']]});
    deepStrictEqual(failureOf(outcome), {kind: 'noResultBlock'});
  });

  it('V4: any other status of the script is a script failure', async () => {
    const {outcome} = await runTransfer({
      installs: [block('CreateInstallDirFailed')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'scriptFailed',
      status: 'CreateInstallDirFailed',
    });
  });

  it('#668 R1: a script failure with a written path carries the write failure', async () => {
    const {outcome} = await runTransfer({
      installs: [
        block(
          'CreateInstallDirFailed',
          'server.writeFailedPath=/h/.s/bin/abc',
          'server.writeFailedError=mkdir: Permission denied',
        ),
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'scriptFailed',
      status: 'CreateInstallDirFailed',
      writeFailure: {path: '/h/.s/bin/abc', error: 'mkdir: Permission denied'},
    });
  });

  it('F-2408.BR-3: a host lock that stays busy ends in retries exhausted', async () => {
    const {outcome} = await runTransfer({
      lockLoop: () => Promise.resolve(EXHAUSTED),
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'retriesExhausted',
      attempts: 3,
    });
  });
});

describe('the client file is deleted on every path (F-3902.6)', () => {
  const CLIENT = {where: 'client'} as const;

  it('V4: after a cancelled download', async () => {
    const {removed} = await runTransfer({
      plan: CLIENT,
      downloadResults: [{kind: 'cancelled'}],
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('V4: after a failed copy', async () => {
    const {removed} = await runTransfer({
      plan: CLIENT,
      copies: copiesFailing({kind: 'copyFailed', detail: 'no space'}),
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('V4: after a cancelled copy', async () => {
    const {removed} = await runTransfer({
      plan: CLIENT,
      copies: copiesFailing({kind: 'cancelled', detail: 'stopped'}),
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('V4: after a download port that throws', async () => {
    const removed: string[] = [];
    await runTransfer({plan: CLIENT, downloadRejects: true, removed}).catch(
      () => undefined,
    );
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('V4: a download port that throws is not hidden', async () => {
    await rejects(runTransfer({plan: CLIENT, downloadRejects: true}), {
      message: 'port crashed',
    });
  });

  it('V4: a file that cannot be deleted does not turn a success into a failure', async () => {
    const {outcome} = await runTransfer({plan: CLIENT, removeRejects: true});
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: a file that cannot be deleted does not change the kind of a failure', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      removeRejects: true,
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'unpack'});
  });
});

describe('the copy left on the host is deleted (V4)', () => {
  const CLIENT = {where: 'client'} as const;

  const CLOSED: ScriptAnswer = {
    interpreter: 'posixShell',
    matches: () => true,
    lines: [],
    ending: {kind: 'fail', failure: CHANNEL_CLOSED},
  };

  function deletes(scripts: readonly string[]): boolean[] {
    return scripts.map(script =>
      script.includes(`ARCHIVE_PATH='${REMOTE_COPY}'`),
    );
  }

  it('V4: after a failed copy, whose partial file is the likeliest to be large', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      copies: copiesFailing({kind: 'copyFailed', detail: 'no space'}),
    });
    deepStrictEqual(deletes(discardsOf(channel)), [true]);
  });

  it('V4: after a channel that closed during the install', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      answers: [CLOSED, answering(INSTALLED)],
    });
    deepStrictEqual(deletes(discardsOf(channel)), [true]);
  });

  it('V4: after an install that printed no result block', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      installs: [['no block here'], INSTALLED],
    });
    deepStrictEqual(deletes(discardsOf(channel)), [true]);
  });

  it('V4: after a host lock that stayed busy through every retry', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      lockLoop: () => Promise.resolve(EXHAUSTED),
    });
    deepStrictEqual(deletes(discardsOf(channel)), [true]);
  });

  it('V4: after a cancelled install, with a signal of its own', async () => {
    const controller = new AbortController();
    const {channel} = await runTransfer({
      plan: CLIENT,
      answers: [
        {
          ...CLOSED,
          ending: {
            kind: 'fail',
            failure: {kind: 'cancelled', detail: 'window closed'},
          },
        },
        answering(INSTALLED),
      ],
      cancellation: controller.signal,
    });
    deepStrictEqual(deletes(discardsOf(channel)), [true]);
  });

  it('V4: not after a status the script reported, because the script deleted the file itself', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(discardsOf(channel), []);
  });

  it('V4: not after a success', async () => {
    const {channel} = await runTransfer({plan: CLIENT});
    deepStrictEqual(discardsOf(channel), []);
  });

  it('V4: not for a file the host reads in place', async () => {
    const {channel} = await runTransfer({
      plan: CLIENT,
      inPlace: true,
      answers: [CLOSED, answering(INSTALLED)],
    });
    deepStrictEqual(discardsOf(channel), []);
  });

  it('V4: not for a download on the host', async () => {
    const {channel} = await runTransfer({
      answers: [CLOSED, answering(INSTALLED)],
    });
    deepStrictEqual(discardsOf(channel), []);
  });

  it('R-79: a stalled channel does not hold the result back, and the leftover is logged with its full name', async () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';
    const {outcome, logLines} = await runTransfer({
      plan: CLIENT,
      commit,
      copies: copiesFailing({kind: 'cancelled', detail: 'stopped'}),
      answers: [STALLED],
    });
    deepStrictEqual(
      [failureOf(outcome), logLines],
      [
        {kind: 'cancelled'},
        [
          `info downloaded from ${ADDRESS}`,
          `warn copied archive left at ${HOST_FOLDER}/server-${commit}-1700000000000-${TOKEN}.tar.gz`,
        ],
      ],
    );
  });

  it('V4: a deletion that works logs no warning', async () => {
    const {logLines} = await runTransfer({
      plan: CLIENT,
      copies: copiesFailing({kind: 'copyFailed', detail: 'no space'}),
    });
    deepStrictEqual(
      logLines.filter(line => line.startsWith('warn')),
      [],
    );
  });
});

describe('the kept cache (F-6301.BR-4, BR-5, BR-14)', () => {
  const KEEP: Setup = {
    plan: {where: 'client'},
    cache: {kind: 'kept', archivePath: KEPT, hashes: KEPT_HASHES},
  };

  it('F-6301.BR-5: the download goes to a temporary name beside the cache entry', async () => {
    const {downloads} = await runTransfer(KEEP);
    deepStrictEqual(
      downloads.map(request => request.destination),
      [TEMPORARY],
    );
  });

  it('F-6301.BR-5: the download is renamed into the cache once it is checked', async () => {
    const {renames} = await runTransfer(KEEP);
    deepStrictEqual(renames, [`${TEMPORARY} -> ${KEPT}`]);
  });

  it('F-6301.BR-4: the cache entry is the file that is copied to the host', async () => {
    const {channel} = await runTransfer(KEEP);
    deepStrictEqual(copiesOf(channel), [`${KEPT} -> ${REMOTE_COPY}`]);
  });

  it('F-6301.BR-4: the cache entry is not deleted when the transfer ends', async () => {
    const {removed} = await runTransfer(KEEP);
    deepStrictEqual(removed, [TEMPORARY]);
  });

  it('F-6301.BR-4: an entry already in the cache is used without a download', async () => {
    const {downloads} = await runTransfer({...KEEP, existing: [KEPT]});
    deepStrictEqual(downloads, []);
  });

  it('#4140 (b9f3c08): an entry in the cache with no recorded hash is not used: it is deleted and the archive is downloaded', async () => {
    const {hashes} = hashesRecording({});
    const {downloads, removed} = await runTransfer({
      ...KEEP,
      cache: {kind: 'kept', archivePath: KEPT, hashes},
      existing: [KEPT],
    });
    deepStrictEqual([downloads.length, removed.includes(KEPT)], [1, true]);
  });

  it('#4140 (b9f3c08): an entry in the cache whose digest is not the recorded one is not used: it is deleted and the archive is downloaded', async () => {
    const {hashes} = hashesRecording({[KEPT]: 'aaaa'});
    const {downloads, removed} = await runTransfer({
      ...KEEP,
      cache: {kind: 'kept', archivePath: KEPT, hashes},
      existing: [KEPT],
      digests: {[KEPT]: 'bbbb'},
    });
    deepStrictEqual([downloads.length, removed.includes(KEPT)], [1, true]);
  });

  it('#4140 (b9f3c08): an entry in the cache whose digest is the recorded one is used without a download', async () => {
    const {hashes} = hashesRecording({[KEPT]: 'aaaa'});
    const {downloads} = await runTransfer({
      ...KEEP,
      cache: {kind: 'kept', archivePath: KEPT, hashes},
      existing: [KEPT],
      digests: {[KEPT]: 'aaaa'},
    });
    deepStrictEqual(downloads, []);
  });

  it('#4140 (b9f3c08): a download that is kept records the digest it had when it passed its checks', async () => {
    const {hashes, records} = hashesRecording({});
    await runTransfer({
      ...KEEP,
      cache: {kind: 'kept', archivePath: KEPT, hashes},
      digests: {[TEMPORARY]: 'cccc'},
    });
    deepStrictEqual(records, [`${KEPT} cccc`]);
  });

  it('containers-130: an entry already in the cache is told in the outcome, and a download is not', async () => {
    const found = await runTransfer({...KEEP, existing: [KEPT]});
    const downloaded = await runTransfer(KEEP);
    deepStrictEqual(
      [found.outcome, downloaded.outcome].map(outcome =>
        outcome.kind === 'transferred' ? outcome.fromCache : 'failed',
      ),
      [true, undefined],
    );
  });

  it('F-6301.BR-4: an entry already in the cache is copied to the host', async () => {
    const {channel} = await runTransfer({...KEEP, existing: [KEPT]});
    deepStrictEqual(copiesOf(channel), [`${KEPT} -> ${REMOTE_COPY}`]);
  });

  it('F-6301.BR-4: an entry already in the cache is left in place afterwards', async () => {
    const {removed} = await runTransfer({...KEEP, existing: [KEPT]});
    deepStrictEqual(removed, []);
  });

  it('F-6301.BR-4: an entry already in the cache shows no download phase', async () => {
    const {phases} = await runTransfer({...KEEP, existing: [KEPT]});
    deepStrictEqual(
      phases.map(phase => phase.kind),
      ['copying', 'installing'],
    );
  });

  it('F-6301.6.7: a cache entry the host reads in place is not copied', async () => {
    const {channel} = await runTransfer({...KEEP, inPlace: true});
    deepStrictEqual(copiesOf(channel), []);
  });

  it('F-6301.BR-14: a window that loses the rename to another uses the entry that won', async () => {
    const {outcome} = await runTransfer({
      ...KEEP,
      renameResult: {kind: 'failed', detail: 'target exists'},
      appearsAfterRename: KEPT,
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('F-6301.BR-5: a rename that fails without leaving an entry is a download failure', async () => {
    const {outcome} = await runTransfer({
      ...KEEP,
      renameResult: {kind: 'failed', detail: 'disk is read-only'},
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'localDownload',
      cause: 'clientFile',
      detail: 'disk is read-only',
    });
  });
});

describe('the check of a download (F-6301.BR-6)', () => {
  const KEEP: Setup = {
    plan: {where: 'client'},
    cache: {kind: 'kept', archivePath: KEPT, hashes: KEPT_HASHES},
  };
  const ANNOUNCED = 'ab12';

  function announcing(facts: {
    announcedSha256?: string;
    announcedLength?: number;
  }): DownloadResult {
    return {kind: 'downloaded', facts, finalAddress: ADDRESS};
  }

  const KEPT_MISMATCH: Setup = {
    ...KEEP,
    verification: ['headerHash'],
    downloadResults: [announcing({announcedSha256: ANNOUNCED})],
    digests: {[TEMPORARY]: 'ffff'},
  };

  const NOT_KEPT_MISMATCH: Setup = {
    plan: {where: 'client'},
    verification: ['headerHash'],
    downloadResults: [announcing({announcedSha256: ANNOUNCED})],
    digests: {[LOCAL_FILE]: 'ffff'},
  };

  it('F-6301.AC-12: a body that does not match the announced checksum is a checksum failure', async () => {
    const {outcome} = await runTransfer({
      ...KEEP,
      verification: ['headerHash', 'lengthOnly'],
      downloadResults: [announcing({announcedSha256: ANNOUNCED})],
      digests: {[TEMPORARY]: 'ffff'},
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'verification',
      mismatch: 'checksum',
    });
  });

  it('F-6301.AC-12: a body that does not match is not renamed into the cache', async () => {
    const {renames} = await runTransfer(KEPT_MISMATCH);
    deepStrictEqual(renames, []);
  });

  it('F-6301.AC-12: a body that does not match is deleted', async () => {
    const {removed} = await runTransfer(KEPT_MISMATCH);
    deepStrictEqual(removed, [TEMPORARY]);
  });

  /** The failure of a kept download whose body is shorter than the length the response announced. */
  async function shortBodyFailure(
    rules: readonly Verification[],
  ): Promise<unknown> {
    const {outcome} = await runTransfer({
      ...KEEP,
      verification: rules,
      downloadResults: [announcing({announcedLength: 100})],
      sizes: {[TEMPORARY]: 60},
    });
    return failureOf(outcome);
  }

  const LENGTH_FAILURE = {kind: 'verification', mismatch: 'length'};

  it('F-6301.AC-13: a body shorter than the announced length is a length failure', async () => {
    deepStrictEqual(await shortBodyFailure(['lengthOnly']), LENGTH_FAILURE);
  });

  it('F-6301.BR-6: a body that matches the announced checksum is kept', async () => {
    const {renames} = await runTransfer({
      ...KEEP,
      verification: ['headerHash'],
      downloadResults: [announcing({announcedSha256: ANNOUNCED.toUpperCase()})],
      digests: {[TEMPORARY]: ANNOUNCED},
    });
    deepStrictEqual(renames, [`${TEMPORARY} -> ${KEPT}`]);
  });

  it('F-6301.BR-12: with no announced checksum the length decides', async () => {
    deepStrictEqual(
      await shortBodyFailure(['headerHash', 'lengthOnly']),
      LENGTH_FAILURE,
    );
  });

  it('F-6301.7.E4: a failed check falls back to a download on the host when the plan allows it', async () => {
    const {outcome} = await runTransfer({
      ...KEEP,
      plan: {where: 'client', clientFallback: true},
      verification: ['headerHash'],
      downloadResults: [announcing({announcedSha256: ANNOUNCED})],
      digests: {[TEMPORARY]: 'ffff'},
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: a download that is not kept is checked too', async () => {
    const {outcome} = await runTransfer(NOT_KEPT_MISMATCH);
    deepStrictEqual(failureOf(outcome), {
      kind: 'verification',
      mismatch: 'checksum',
    });
  });

  it('V4: a download that is not kept is deleted after a failed check', async () => {
    const {removed} = await runTransfer(NOT_KEPT_MISMATCH);
    deepStrictEqual(removed, [LOCAL_FILE]);
  });
});

describe('the bounds of a download (R-79)', () => {
  const CLIENT: Setup = {plan: {where: 'client'}};

  function failing(cause: 'stalled' | 'deadline' | 'tooLarge'): DownloadResult {
    return {kind: 'failed', detail: '', cause};
  }

  it('R-79: the request carries the deadline, the stall time and the size ceiling', async () => {
    const {downloads} = await runTransfer(CLIENT);
    deepStrictEqual(
      downloads.map(request => [
        request.deadlineMilliseconds,
        request.stallMilliseconds,
        request.maximumBytes,
      ]),
      [[30_000, 5000, 1_000_000]],
    );
  });

  it('R-79: the request carries the redirect rule of the plan', async () => {
    const {downloads} = await runTransfer({
      plan: {where: 'client', redirect: SOURCE_ONLY},
    });
    deepStrictEqual(
      downloads.map(request => request.redirect),
      [SOURCE_ONLY],
    );
  });

  it('R-79: a body longer than the ceiling is too large even when the port did not say so', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      sizes: {[LOCAL_FILE]: BOUNDS.maximumBytes + 1},
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'tooLarge',
    });
  });

  it('R-79: a body exactly at the ceiling is accepted', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      sizes: {[LOCAL_FILE]: BOUNDS.maximumBytes},
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('R-79: a download that stalled is a timeout of that reason', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [failing('stalled')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'downloadTimeout',
      reason: 'stalled',
    });
  });

  it('R-79: a deadline the port reports is a timeout of that reason', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [failing('deadline')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'downloadTimeout',
      reason: 'deadline',
    });
  });

  it('R-79: a stalled client download falls back to the host when the plan allows it', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', clientFallback: true},
      downloadResults: [failing('stalled')],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('R-79: a body that overran is a server download failure of the size', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [failing('tooLarge')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'tooLarge',
    });
  });

  it('R-79: a body that overran does not fall back to the host', async () => {
    const {channel} = await runTransfer({
      plan: {where: 'client', clientFallback: true},
      downloadResults: [failing('tooLarge')],
    });
    deepStrictEqual(scriptsOf(channel), []);
  });

  it('R-79: a port that never answers ends at the deadline', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadNever: true,
      bounds: {...BOUNDS, deadlineMilliseconds: 30},
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'downloadTimeout',
      reason: 'deadline',
    });
  });

  it('R-79: a port that never answers is told to stop at the deadline', async () => {
    const {downloads} = await runTransfer({
      ...CLIENT,
      downloadNever: true,
      bounds: {...BOUNDS, deadlineMilliseconds: 30},
    });
    deepStrictEqual(
      downloads.map(request => request.cancellation.aborted),
      [true],
    );
  });

  it('R-79: a port that never answers still has its file deleted', async () => {
    const {removed} = await runTransfer({
      ...CLIENT,
      downloadNever: true,
      bounds: {...BOUNDS, deadlineMilliseconds: 30},
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });

  it('R-79: a cancellation of the caller ends a port that never answers as a cancellation', async () => {
    const controller = new AbortController();
    controller.abort(new Error('window closed'));
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadNever: true,
      cancellation: controller.signal,
    });
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });
});

describe('the host of the final response (contracts V4, redirects)', () => {
  const CLIENT: Setup = {plan: {where: 'client'}};
  const GITHUB = 'https://github.com/example/releases/download/1/server.tar.gz';
  const GITHUB_RULE: RedirectRule = {
    kind: 'hosts',
    hosts: [
      'github.com',
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
    ],
  };

  function endingAt(finalAddress: string): DownloadResult {
    return {kind: 'downloaded', facts: {}, finalAddress};
  }

  it('V4: a response from the source host is accepted', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt(`${ADDRESS}?token=1`)],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: a response from another host is a server download failure of the redirect', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('https://elsewhere.example.invalid/x')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: release assets of github.com may come from the hosts the table lists', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', address: GITHUB, redirect: GITHUB_RULE},
      downloadResults: [
        endingAt('https://release-assets.githubusercontent.com/x'),
      ],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: a host the table does not list for github.com is refused', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', address: GITHUB, redirect: GITHUB_RULE},
      downloadResults: [endingAt('https://cdn.example.invalid/x')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: a final address that is not an address is refused', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('not an address')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: a download from https must not end over http on the source host', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [
        endingAt('http://download.example.invalid/server.tar.gz'),
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: a download from https must not end over http on a host the table lists', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', address: GITHUB, redirect: GITHUB_RULE},
      downloadResults: [
        endingAt('http://release-assets.githubusercontent.com/x'),
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: a download from http may end over http', async () => {
    const address = 'http://download.example.invalid/server.tar.gz';
    const {outcome} = await runTransfer({
      plan: {where: 'client', address},
      downloadResults: [endingAt(address)],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('server-22: an override plan may end on a foreign https host', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', redirect: {kind: 'any'}},
      downloadResults: [endingAt('https://cdn.elsewhere.invalid/x')],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('server-22: an override plan may not end on http', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', redirect: {kind: 'any'}},
      downloadResults: [endingAt('http://cdn.elsewhere.invalid/x')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('server-22: a product template plan passes on its listed hosts and fails on another', async () => {
    const plan = {
      where: 'client' as const,
      redirect: {
        kind: 'hosts' as const,
        hosts: ['download.example.invalid', 'cdn.example.invalid'],
      },
    };
    const listed = await runTransfer({
      plan,
      downloadResults: [endingAt('https://cdn.example.invalid/x')],
    });
    const unlisted = await runTransfer({
      plan,
      downloadResults: [endingAt('https://other.example.invalid/x')],
    });
    deepStrictEqual(
      [listed.outcome.kind, failureOf(unlisted.outcome)],
      ['transferred', {kind: 'serverDownload', cause: 'redirectHost'}],
    );
  });

  it('V4: a download from http may end over https', async () => {
    const {outcome} = await runTransfer({
      plan: {where: 'client', address: 'http://download.example.invalid/x'},
      downloadResults: [endingAt('https://download.example.invalid/x')],
    });
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: a final address of another scheme is refused', async () => {
    const {outcome} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('ftp://download.example.invalid/x')],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'serverDownload',
      cause: 'redirectHost',
    });
  });

  it('V4: the log has the origin and path of the final address, not its query', async () => {
    const {logLines} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt(`${ADDRESS}?sig=abc&expires=1`)],
    });
    deepStrictEqual(logLines, [`info downloaded from ${ADDRESS}`]);
  });

  it('V4: the log has no fragment and no user name of the final address', async () => {
    const {logLines} = await runTransfer({
      ...CLIENT,
      downloadResults: [
        endingAt(
          'https://user:secret@download.example.invalid/server.tar.gz#frag',
        ),
      ],
    });
    deepStrictEqual(logLines, [`info downloaded from ${ADDRESS}`]);
  });

  it('V4: a final address that is not an address is logged as such', async () => {
    const {logLines} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('not an address')],
    });
    deepStrictEqual(logLines, ['info downloaded from (not an address)']);
  });

  it('V4: the final address is logged', async () => {
    const {logLines} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('https://elsewhere.example.invalid/x')],
    });
    deepStrictEqual(logLines, [
      'info downloaded from https://elsewhere.example.invalid/x',
    ]);
  });

  it('V4: a refused host does not fall back to the host download', async () => {
    const {channel} = await runTransfer({
      plan: {where: 'client', clientFallback: true},
      downloadResults: [endingAt('https://elsewhere.example.invalid/x')],
    });
    deepStrictEqual(scriptsOf(channel), []);
  });

  it('V4: a refused download is deleted', async () => {
    const {removed} = await runTransfer({
      ...CLIENT,
      downloadResults: [endingAt('https://elsewhere.example.invalid/x')],
    });
    deepStrictEqual(removed, [LOCAL_FILE]);
  });
});

describe('a cache entry the host cannot unpack (F-6301.BR-4)', () => {
  const FOUND: Setup = {
    plan: {where: 'client'},
    cache: {kind: 'kept', archivePath: KEPT, hashes: KEPT_HASHES},
    existing: [KEPT],
    copies: [
      {matches: () => true, ending: {kind: 'copied'}},
      {matches: () => true, ending: {kind: 'copied'}},
    ],
  };
  const BAD_ENTRY = {
    ...FOUND,
    installs: [block('UnpackFailed'), INSTALLED],
  };

  it('V4: is deleted and downloaded once more in the same transfer', async () => {
    const {outcome} = await runTransfer(BAD_ENTRY);
    deepStrictEqual(outcome.kind, 'transferred');
  });

  it('V4: the entry is deleted', async () => {
    const {removed} = await runTransfer(BAD_ENTRY);
    deepStrictEqual(removed, [KEPT, TEMPORARY]);
  });

  it('V4: the new download takes its place', async () => {
    const {renames} = await runTransfer(BAD_ENTRY);
    deepStrictEqual(renames, [`${TEMPORARY} -> ${KEPT}`]);
  });

  it('V4: it is downloaded once, not in a loop', async () => {
    const {downloads} = await runTransfer({
      ...FOUND,
      installs: [block('UnpackFailed'), block('UnpackFailed')],
    });
    deepStrictEqual(downloads.length, 1);
  });

  it('V4: a second failure to unpack is the outcome', async () => {
    const {outcome} = await runTransfer({
      ...FOUND,
      installs: [block('UnpackFailed'), block('UnpackFailed')],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'unpack'});
  });

  it('V4: another failure with a found entry leaves the entry alone', async () => {
    const {removed} = await runTransfer({
      ...FOUND,
      installs: [block('CreateInstallDirFailed')],
    });
    deepStrictEqual(removed, []);
  });

  it('V4: a download of this run that the host cannot unpack is not downloaded again', async () => {
    const {downloads} = await runTransfer({
      plan: {where: 'client'},
      cache: {kind: 'kept', archivePath: KEPT, hashes: KEPT_HASHES},
      installs: [block('UnpackFailed')],
    });
    deepStrictEqual(downloads.length, 1);
  });
});

describe("the names of the transfer's files (F-6301.BR-14)", () => {
  const KEEP: Setup = {
    plan: {where: 'client'},
    cache: {kind: 'kept', archivePath: KEPT, hashes: KEPT_HASHES},
  };

  async function destinationFor(token: string): Promise<string[]> {
    const {downloads} = await runTransfer({...KEEP, token});
    return downloads.map(request => request.destination);
  }

  it('F-6301.BR-14: two windows that start in the same millisecond write different files', async () => {
    deepStrictEqual(
      [await destinationFor('a'), await destinationFor('b')],
      [[`${KEPT}_1700000000000-a`], [`${KEPT}_1700000000000-b`]],
    );
  });

  it('F-6301.BR-14: the copy on the host carries the token too', async () => {
    const {channel} = await runTransfer({...KEEP, token: 'b'});
    deepStrictEqual(copiesOf(channel), [
      `${KEPT} -> ${HOST_FOLDER}/server-abc1230000000000000000000000000000000000-1700000000000-b.tar.gz`,
    ]);
  });

  it('F-6301.BR-14: a download that is not kept carries the token in the client folder', async () => {
    const {downloads} = await runTransfer({
      plan: {where: 'client'},
      token: 'b',
    });
    deepStrictEqual(
      downloads.map(request => request.destination),
      [
        path.join(
          CLIENT_FOLDER,
          'download-server-abc1230000000000000000000000000000000000-1700000000000-b.tar.gz',
        ),
      ],
    );
  });
});

describe('a host that is the client itself (card #2681)', () => {
  it('F-2701 AC-18: the download and the copy on the host have different names, so a copy into the same folder never writes onto its source', async () => {
    const {channel} = await runTransfer({plan: {where: 'client'}});
    deepStrictEqual(
      copiesOf(channel).map(copy =>
        copy
          .split(' -> ')
          .map(file => path.posix.basename(file.replaceAll('\\', '/'))),
      ),
      [[`download-${ARCHIVE_NAME}`, ARCHIVE_NAME]],
    );
  });
});

describe('the transfer with credentials (card server-23)', () => {
  const CLIENT = {where: 'client'} as const;
  const NETRC = 'machine files.example.invalid login alice password s3cret-pw';

  it('server-23: the netrc is read once per transfer, and the download is given the authorization it builds', async () => {
    const {downloads, netrcReads} = await runTransfer({
      plan: CLIENT,
      netrc: NETRC,
    });
    deepStrictEqual(
      [
        netrcReads,
        downloads.map(request => [
          request.authorizationFor('https://files.example.invalid/a'),
          request.authorizationFor('https://other.example.invalid/a'),
        ]),
      ],
      [
        1,
        [
          [
            `Basic ${Buffer.from('alice:s3cret-pw').toString('base64')}`,
            undefined,
          ],
        ],
      ],
    );
  });

  it('server-23: a missing netrc gives no credentials', async () => {
    const {downloads} = await runTransfer({plan: CLIENT});
    deepStrictEqual(
      downloads.map(request =>
        request.authorizationFor('https://files.example.invalid/a'),
      ),
      [undefined],
    );
  });

  it('server-23: a netrc that cannot be read is logged by its code, and the download goes on without credentials', async () => {
    const reading = Object.assign(new Error('EISDIR: /home/user/.netrc'), {
      code: 'EISDIR',
    });
    const {outcome, downloads, logLines} = await runTransfer({
      plan: CLIENT,
      netrc: reading,
    });
    deepStrictEqual(
      [
        outcome.kind,
        downloads.map(request =>
          request.authorizationFor('https://files.example.invalid/a'),
        ),
        logLines.filter(line => line.includes('netrc')),
      ],
      [
        'transferred',
        [undefined],
        ['warn the netrc file could not be read (EISDIR)'],
      ],
    );
  });

  it('server-23: a read that fails with no code is logged as unknown', async () => {
    const {logLines} = await runTransfer({
      plan: CLIENT,
      netrc: new Error('boom'),
    });
    deepStrictEqual(
      logLines.filter(line => line.includes('netrc')),
      ['warn the netrc file could not be read (unknown)'],
    );
  });

  it('server-23: an unauthorized answer is a localDownload failure of that cause, with the status and the detail', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      downloadResults: [
        {
          kind: 'failed',
          detail:
            'Server returned 401: the source at files.example.invalid asks for credentials.',
          cause: 'unauthorized',
          status: 401,
        },
      ],
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'localDownload',
      cause: 'unauthorized',
      detail:
        'Server returned 401: the source at files.example.invalid asks for credentials.',
      status: 401,
    });
  });

  it('server-23: the log shows neither the password nor the login nor the file’s text', async () => {
    const {logLines} = await runTransfer({
      plan: CLIENT,
      netrc: `${NETRC}\n`,
      downloadResults: [
        {kind: 'failed', detail: 'HTTP 404', cause: 'httpStatus', status: 404},
      ],
    });
    deepStrictEqual(
      logLines.filter(
        line =>
          line.includes('s3cret-pw') ||
          line.includes('alice') ||
          line.includes('machine'),
      ),
      [],
    );
  });
});

describe('the copy to the host that makes no progress (card connect-122)', () => {
  const CLIENT = {where: 'client'} as const;

  /** The answers to the looks at the copied file's size, one each, then the answer to any other script. */
  function sizeAnswers(sizes: readonly number[]): ScriptAnswer[] {
    return [
      ...sizes.map((size): ScriptAnswer => ({
        interpreter: 'posixShell',
        matches: script => script.startsWith('wc -c'),
        lines: [String(size)],
        ending: {kind: 'exit', status: 0},
      })),
      answering([]),
      answering([]),
    ];
  }

  const HELD: CopyAnswer[] = [
    {matches: () => true, ending: {kind: 'holdUntilCancelled'}},
  ];

  it('F-2405 AC-21: a copy whose file does not grow is ended at the stall bound', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: HELD,
      copyStall: 90,
      answers: sizeAnswers(new Array<number>(50).fill(100)),
    });
    deepStrictEqual(failureOf(outcome), {kind: 'copyStalled'});
  });

  it('F-2405 AC-21: a copy whose file grows is not ended by the bound, only by its caller', async () => {
    const caller = new AbortController();
    setTimeout(() => {
      caller.abort();
    }, 300);
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: HELD,
      copyStall: 90,
      cancellation: caller.signal,
      answers: sizeAnswers([...Array(50).keys()].map(step => step * 10)),
    });
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });

  it('F-2405 AC-21: a copy that fails at once ends on its failure, not on the bound', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: copiesFailing({kind: 'copyFailed', detail: 'scp: exit 1'}),
      copyStall: 90,
      answers: sizeAnswers([]),
    });
    deepStrictEqual(failureOf(outcome), {
      kind: 'copy',
      failure: {kind: 'copyFailed', detail: 'scp: exit 1'},
    });
  });

  it('F-2405 AC-21: a look at the size that fails counts as no growth', async () => {
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: HELD,
      copyStall: 90,
      answers: [
        ...Array.from({length: 3}, (): ScriptAnswer => ({
          interpreter: 'posixShell',
          matches: script => script.startsWith('wc -c'),
          lines: [],
          ending: {
            kind: 'fail',
            failure: {kind: 'channelClosed', detail: 'closed'},
          },
        })),
        ...Array.from({length: 50}, () => answering([])),
      ],
    });
    deepStrictEqual(failureOf(outcome), {kind: 'copyStalled'});
  });

  it('F-2405 AC-21: on a Windows host the size is looked at in PowerShell, quotes doubled, and a file that does not grow stalls', async () => {
    const looked: string[] = [];
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: HELD,
      copyStall: 90,
      windows: true,
      answers: Array.from({length: 50}, () => ({
        interpreter: 'powershell' as const,
        matches: (script: string) => {
          looked.push(script);
          return true;
        },
        lines: ['100'],
        ending: {kind: 'exit' as const, status: 0},
      })),
    });
    deepStrictEqual(
      [failureOf(outcome), looked[0]?.startsWith('(Get-Item -LiteralPath')],
      [{kind: 'copyStalled'}, true],
    );
  });

  /** A held copy whose login shows the given inputs. */
  function heldWithInputs(
    inputs: ReadonlyArray<{open: boolean; afterMilliseconds: number}>,
  ): CopyAnswer[] {
    return [
      {matches: () => true, ending: {kind: 'holdUntilCancelled'}, inputs},
    ];
  }

  it('F-2405 AC-21: an input of the copy login left open past the bound does not end the copy', async () => {
    const caller = new AbortController();
    setTimeout(() => {
      caller.abort();
    }, 300);
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: heldWithInputs([{open: true, afterMilliseconds: 10}]),
      copyStall: 90,
      cancellation: caller.signal,
      answers: sizeAnswers(new Array<number>(50).fill(0)),
    });
    deepStrictEqual(failureOf(outcome), {kind: 'cancelled'});
  });

  it('F-2405 AC-21: the bound starts over when the input closes, and a file that then does not grow ends the copy at it', async () => {
    const started = Date.now();
    const {outcome} = await runTransfer({
      plan: CLIENT,
      copies: heldWithInputs([
        {open: true, afterMilliseconds: 10},
        {open: false, afterMilliseconds: 250},
      ]),
      copyStall: 90,
      answers: sizeAnswers(new Array<number>(50).fill(0)),
    });
    deepStrictEqual(
      [failureOf(outcome), Date.now() - started >= 250 + 80],
      [{kind: 'copyStalled'}, true],
    );
  });
});

describe('a manual bootstrap (F-2406, ruling-2878-manual-bootstrap)', () => {
  const ARCHIVE = '/home/me/vscode-remote-ssh-bootstrap/vscode-server.tar.gz';
  const STAGED = `${CLIENT_FOLDER}/vsc_server_1/vscode-server.tar.gz`;

  it('7.E1: an archive that is not at its path ends the transfer with its path, with no download and no copy', async () => {
    const bootstrapped = await runTransfer({
      plan: {where: 'client', clientFallback: false},
      bootstrapArchive: ARCHIVE,
    });
    deepStrictEqual(
      {
        outcome: bootstrapped.outcome,
        downloads: bootstrapped.downloads.length,
        calls: bootstrapped.channel.calls.length,
      },
      {
        outcome: {
          kind: 'failed',
          failure: {kind: 'localBootstrap', cause: 'missing', path: ARCHIVE},
        },
        downloads: 0,
        calls: 0,
      },
    );
  });

  it("7.E2: an archive that cannot be staged ends the transfer with the file system's text, before any copy", async () => {
    const bootstrapped = await runTransfer({
      plan: {where: 'client', clientFallback: false},
      bootstrapArchive: ARCHIVE,
      existing: [ARCHIVE],
      staged: {kind: 'failed', detail: 'EACCES: permission denied'},
    });
    deepStrictEqual(
      {outcome: bootstrapped.outcome, calls: bootstrapped.channel.calls.length},
      {
        outcome: {
          kind: 'failed',
          failure: {
            kind: 'localBootstrap',
            cause: 'unreadable',
            detail: 'EACCES: permission denied',
          },
        },
        calls: 0,
      },
    );
  });

  it("F-2406 BR-4, 7.E3 (card #2949): a folder at the archive's path is staged and copied as any file is, not refused as missing", async () => {
    const bootstrapped = await runTransfer({
      plan: {where: 'client', clientFallback: false},
      bootstrapArchive: ARCHIVE,
      entries: [ARCHIVE],
      staged: {kind: 'staged', archive: STAGED},
    });
    deepStrictEqual(
      {
        kind: bootstrapped.outcome.kind,
        copied: bootstrapped.channel.calls.flatMap(call =>
          call.operation === 'copyToHost' ? [call.request.localFile] : [],
        ),
      },
      {kind: 'transferred', copied: [STAGED]},
    );
  });

  it('5.0 steps 4–6, BR-6: a staged archive is copied and installed into the install folder, with no download', async () => {
    const bootstrapped = await runTransfer({
      plan: {where: 'client', clientFallback: false},
      bootstrapArchive: ARCHIVE,
      existing: [ARCHIVE],
      staged: {kind: 'staged', archive: STAGED},
    });
    deepStrictEqual(
      {
        kind: bootstrapped.outcome.kind,
        downloads: bootstrapped.downloads.length,
        copied: bootstrapped.channel.calls.flatMap(call =>
          call.operation === 'copyToHost' ? [call.request.localFile] : [],
        ),
        intoInstall: scriptsOf(bootstrapped.channel).some(script =>
          script.includes("ARCHIVE_INTO_INSTALL='yes'"),
        ),
      },
      {
        kind: 'transferred',
        downloads: 0,
        copied: [STAGED],
        intoInstall: true,
      },
    );
  });
});

/** The step each script the channel ran is, by what only that step's body holds. */
function stepwiseStepsOf(channel: RecordingChannel): string[] {
  return scriptsOf(channel).map(script => {
    if (script.includes('cat >"$STAGING.archive"')) {
      return 'unpack';
    }
    return script.includes('ASIDE=') ? 'activate' : 'prepare';
  });
}

/** What each stepwise step prints, in order: the staging folder made, the archive unpacked, the folder put in place. */
const STEPWISE_OK = [
  block('Ok', 'server.stagingDir=/staging'),
  block('Ok'),
  block('Ok', `server.installDir=${INSTALL_FOLDER}`),
] as const;

describe('the stepwise install (card #5222, con-2)', () => {
  it('(con2-steps) the host is asked to prepare, to unpack and to activate, in that order, and the install folder is reported', async () => {
    const {channel, outcome} = await runTransfer({
      stepwise: true,
      plan: {where: 'client'},
      installs: STEPWISE_OK,
    });
    deepStrictEqual(
      [stepwiseStepsOf(channel), outcome],
      [
        ['prepare', 'unpack', 'activate'],
        {kind: 'transferred', installFolder: INSTALL_FOLDER},
      ],
    );
  });

  it('(con2-steps) the unpack step reads the client archive on its standard input', async () => {
    const {channel} = await runTransfer({
      stepwise: true,
      plan: {where: 'client'},
      installs: STEPWISE_OK,
    });
    deepStrictEqual(
      channel.calls.flatMap(call =>
        call.operation === 'runScript' ? [call.request.input] : [],
      )[1],
      {kind: 'file', localFile: LOCAL_FILE},
    );
  });

  it('(con2-no-fallback) a failed client download fails the install with its own kind, though the plan allows the host a try, and the host runs no step', async () => {
    const {channel, outcome} = await runTransfer({
      stepwise: true,
      plan: {where: 'client', ...FALLBACK},
      downloadResults: [{kind: 'failed', detail: 'fetch failed'}],
    });
    deepStrictEqual(
      [failureOf(outcome), scriptsOf(channel)],
      [{kind: 'localDownload', cause: 'network', detail: 'fetch failed'}, []],
    );
  });

  it('(con2-no-fallback) the single-script install of the same plan falls back to the host after the same failure', async () => {
    const {channel} = await runTransfer({
      plan: {where: 'client', ...FALLBACK},
      downloadResults: [{kind: 'failed', detail: 'fetch failed'}],
    });
    deepStrictEqual(installsOf(channel).length, 1);
  });

  it('(con2-steps) a prepare step that fails ends the install before the unpack', async () => {
    const {channel, outcome} = await runTransfer({
      stepwise: true,
      plan: {where: 'client'},
      installs: [block('CreateInstallDirFailed')],
    });
    deepStrictEqual(
      [stepwiseStepsOf(channel), outcome.kind],
      [['prepare'], 'failed'],
    );
  });

  it('(con2-steps) an unpack step that fails ends the install before the activate, with its facts', async () => {
    const {channel, outcome} = await runTransfer({
      stepwise: true,
      plan: {where: 'client'},
      installs: [
        STEPWISE_OK[0],
        block('UnpackFailed', 'install.unpackStep=stage'),
      ],
    });
    deepStrictEqual(
      [stepwiseStepsOf(channel), failureOf(outcome)],
      [['prepare', 'unpack'], {kind: 'unpack', step: 'stage'}],
    );
  });

  it('(con2-steps) the install says it is installing once, when the archive reaches the host', async () => {
    const {phases} = await runTransfer({
      stepwise: true,
      plan: {where: 'client'},
      installs: STEPWISE_OK,
    });
    deepStrictEqual(
      phases.filter(phase => phase.kind === 'installing'),
      [{kind: 'installing'}],
    );
  });

  it('(con2-single-unchanged) the single-script install is one install script and nothing else', async () => {
    const {channel} = await runTransfer();
    deepStrictEqual(scriptsOf(channel).length, 1);
  });
});
