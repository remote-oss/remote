import {deepStrictEqual} from 'node:assert';
import type {Logger} from 'lib-log';
import {OVERRIDE_POLICIES, type ProductProfile} from 'lib-product';
import type {
  AcceptanceStore,
  LicenceModal,
  ModalAnswer,
  ProbedHost,
  TransferInput,
  TransferOutcome,
} from 'lib-server';
import {wslPolicy} from 'lib-server';
import {
  ensureServer,
  type EnsureServerDependencies,
  type EnsureServerInput,
  type EnsureServerOutcome,
} from '../../src/server/ensure-server.ts';

const PROFILE: ProductProfile = {
  applicationName: 'wslfixture',
  version: '9.8.7',
  commit: 'abc123',
  quality: 'stable',
  release: '',
  serverApplicationName: 'wslfixture-server',
  serverDataFolderName: '.wslfixture-server',
  dataFolderName: '.wslfixture',
  tunnelApplicationName: 'wslfixture-tunnel',
  urlProtocol: 'wslfixture',
  serverDownloadRedirectHosts: [],
  serverDownloadUrlTemplate: '',
  cliDownloadUrlTemplate: '',
  updateUrl: '',
  downloadUrl: '',
  serverLicense: [],
  serverLicenseUrl: '',
};

const HOST: ProbedHost = {
  operatingSystem: 'linux',
  architecture: 'x64',
  libc: 'glibc',
  release: 'ubuntu',
  prettyName: 'Ubuntu',
  home: '/home/user',
  temporaryFolder: '/tmp',
  loginShell: '/bin/bash',
  tools: ['wget'],
  busyboxWget: false,
  sshAuthSock: '',
  display: '',
  installed: false,
  installFolder: '/home/user/.fixture-server/bin/abc123',
  treeComplete: false,
};

const OVERRIDE = {
  value: 'https://example.invalid/server-${os}-${arch}-${commit}.tar.gz',
  layer: 'defaultProfileUser',
} as const;

const SETTING = 'remote.WSL.serverDownloadUrlTemplate';

/** What one run did: its outcome, the questions asked, and the transfers started. */
interface Run {
  outcome: EnsureServerOutcome;
  asked: string[];
  transfers: TransferInput[];
}

function logger(): Logger {
  function none(): void {
    return undefined;
  }
  return {
    trace: none,
    debug: none,
    info: none,
    warn: none,
    error: none,
  } as unknown as Logger;
}

async function run(
  parts: {
    input?: Partial<EnsureServerInput>;
    answer?: ModalAnswer;
    accepted?: boolean;
    transferred?: TransferOutcome;
  } = {},
): Promise<Run> {
  const asked: string[] = [];
  const transfers: TransferInput[] = [];
  const store: AcceptanceStore = {
    isAccepted: () => parts.accepted === true,
    accept: () => Promise.resolve(),
  };
  const modal: LicenceModal = {
    askUser: termsUrl => {
      asked.push(termsUrl);
      return Promise.resolve(parts.answer ?? 'accept');
    },
  };
  const dependencies = {
    policy: wslPolicy({
      scriptLessStartup: false,
      environmentSetupPath: undefined,
    }),
    store,
    modal,
    logger: logger(),
    overridePolicy: OVERRIDE_POLICIES['remote-wsl'],
    runTransfer: (request: TransferInput) => {
      transfers.push(request);
      return Promise.resolve(
        parts.transferred ?? {
          kind: 'transferred',
          installFolder: '/home/user/.fixture-server/bin/abc123',
        },
      );
    },
    downloadBounds: {},
    hashes: {read: () => undefined, record: () => Promise.resolve()},
    installParameters: {},
    newTemporaryToken: () => 'token',
    discardDeadlineMilliseconds: 1000,
    onPhase: () => undefined,
  } as unknown as EnsureServerDependencies;
  const outcome = await ensureServer(
    {
      profile: PROFILE,
      host: HOST,
      serverDataFolderName: '.fixture-server',
      launcher: 'bin/fixture-server',
      windowsHome: 'C:\\Users\\me',
      override: OVERRIDE,
      clientFolder: 'C:\\Temp',
      cancellation: new AbortController().signal,
      ...parts.input,
    },
    dependencies,
  );
  return {outcome, asked, transfers};
}

describe('D7 ensureServer: the order of the server’s sources (brief-wsl-connect §2)', () => {
  it('F-7902 rule 7, F-6301 AC-27 (con7-no-source): with no override and no product source the outcome is the missing-location dialog’s facts, and nothing is asked or transferred', async () => {
    const {outcome, asked, transfers} = await run({
      input: {override: undefined},
    });
    deepStrictEqual(
      [outcome, asked, transfers.length],
      [
        {kind: 'noSource', applicationName: 'wslfixture', settingKey: SETTING},
        [],
        0,
      ],
    );
  });

  it('F-7902 rule 7 (con7-bad-template): a template that cannot be used is the same dialog with its problem and the setting’s key', async () => {
    const {outcome, transfers} = await run({
      input: {
        override: {
          value: 'https://x.invalid/${nonsense}',
          layer: 'defaultProfileUser',
        },
      },
    });
    deepStrictEqual(
      [
        outcome.kind,
        'settingKey' in outcome ? outcome.settingKey : '',
        transfers.length,
      ],
      ['invalidTemplate', SETTING, 0],
    );
  });

  it('F-7902 rule 6 (con7-reuse-no-source): an installed server of the client’s commit is reused with no source at all, and nothing is transferred', async () => {
    const {outcome, transfers} = await run({
      input: {host: {...HOST, installed: true}, override: undefined},
    });
    deepStrictEqual(
      [outcome, transfers.length],
      [
        {
          kind: 'reused',
          installFolder: HOST.installFolder,
          acceptanceFlag: false,
        },
        0,
      ],
    );
  });

  it('F-6301 AC-2, AC-3, AC-26 (con7-cache-path): a download goes through the kept cache of the Windows side, in the product’s folder by quality and commit and under the entry name of the resolved address', async () => {
    const {outcome, transfers} = await run();
    const cache = transfers[0]?.cache;
    deepStrictEqual(
      [
        outcome,
        cache?.kind === 'kept' ? cache.archivePath : undefined,
        transfers[0]?.verification,
        transfers[0]?.hostFolder,
      ],
      [
        {
          kind: 'installed',
          installFolder: '/home/user/.fixture-server/bin/abc123',
          acceptanceFlag: false,
          fromCache: false,
        },
        'C:\\Users\\me\\vscode-remote-wsl\\wslfixture\\stable\\abc123\\linux-x64-server-linux-x64-abc123.tar.gz',
        ['headerHash', 'lengthOnly'],
        '/tmp',
      ],
    );
  });

  it('F-6301 AC-26 (con7-cache-platform): the entry name carries the probe’s platform: alpine for a musl host, arm64 for an arm64 one, x64 otherwise', async () => {
    const names = await Promise.all(
      [
        {...HOST, libc: 'musl'},
        {...HOST, architecture: 'arm64'},
      ].map(async host => {
        const {transfers} = await run({input: {host: host as ProbedHost}});
        const cache = transfers[0]?.cache;
        return cache?.kind === 'kept'
          ? cache.archivePath.split('\\').pop()
          : undefined;
      }),
    );
    deepStrictEqual(names, [
      'linux-alpine-server-alpine-x64-abc123.tar.gz',
      'linux-arm64-server-linux-arm64-abc123.tar.gz',
    ]);
  });

  it('F-6301 AC-5 (con7-from-cache): an archive an earlier connect left is reported as taken from the cache', async () => {
    const {outcome} = await run({
      transferred: {
        kind: 'transferred',
        installFolder: '/f',
        fromCache: true,
      },
    });
    deepStrictEqual(outcome.kind === 'installed' && outcome.fromCache, true);
  });

  it('F-6301 AC-12 (con7-transfer-failure): a failed transfer is the failure, unchanged', async () => {
    const {outcome} = await run({
      transferred: {
        kind: 'failed',
        failure: {kind: 'verification', mismatch: 'checksum'},
      },
    });
    deepStrictEqual(outcome, {
      kind: 'failed',
      failure: {kind: 'verification', mismatch: 'checksum'},
    });
  });
});

describe('D7 ensureServer: the licence comes before the cache, the download and the reuse (F-7902 rule 9)', () => {
  const LICENSED = {
    profile: {...PROFILE, serverLicense: ['the terms']},
  };

  it('F-7902 rule 9, F-6304 BR-15 (con7-licence-asked): a user-set source under a licensed client is asked about first; accepting goes on with the licence switch', async () => {
    const {outcome, asked, transfers} = await run({input: LICENSED});
    deepStrictEqual(
      [
        asked.length,
        transfers.length,
        outcome.kind === 'installed' && outcome.acceptanceFlag,
      ],
      [1, 1, true],
    );
  });

  it('F-7902 rule 9, F-6304 BR-15 (con7-licence-declined): declining stops before any transfer', async () => {
    const {outcome, transfers} = await run({
      input: LICENSED,
      answer: 'cancel',
    });
    deepStrictEqual(
      [outcome, transfers.length],
      [{kind: 'licenceDeclined'}, 0],
    );
  });

  it('F-7902 rule 9, F-6304 BR-15 (con7-licence-remembered): a remembered acceptance asks nothing', async () => {
    const {asked, transfers} = await run({input: LICENSED, accepted: true});
    deepStrictEqual([asked.length, transfers.length], [0, 1]);
  });

  it('F-7902 rule 9, F-6304 BR-15 (con7-licence-on-reuse): reusing an installed server of a licensed client asks too, and declining stops the start', async () => {
    const {outcome, asked} = await run({
      input: {...LICENSED, host: {...HOST, installed: true}},
      answer: 'cancel',
    });
    deepStrictEqual([outcome, asked.length], [{kind: 'licenceDeclined'}, 1]);
  });

  it('F-7902 rule 9 (con7-licence-source-based): a licensed client whose source is a release of the MIT build is not asked, since the source decides', async () => {
    const {asked, transfers} = await run({
      input: {
        ...LICENSED,
        override: {
          value:
            'https://github.com/VSCodium/vscodium/releases/download/1/server-${os}-${arch}.tar.gz',
          layer: 'defaultProfileUser',
        },
      },
    });
    deepStrictEqual([asked.length, transfers.length], [0, 1]);
  });
});
