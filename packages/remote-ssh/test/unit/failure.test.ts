import {deepStrictEqual} from 'node:assert';
import {
  directInstallRefusal,
  EXEC_SERVER_MANUAL_BOOTSTRAP,
  EXEC_SERVER_NO_CLI,
  EXEC_SERVER_SETTING_OFF,
  failedWith,
  KIND_MAY_RECOVER,
  ofAcquire,
  ofChannel,
  ofConnection,
  ofPlan,
  ofProbe,
  ofStart,
  ofTransfer,
  reconnectionLimitReached,
  type FailedKind,
  type FailureContext,
  type FailureDetail,
} from '../../src/pipeline/failure.ts';

const RECONNECTION: FailureContext = {
  attempt: 3,
  isReconnection: true,
  maximumReconnectionAttempts: null,
  userAlreadyNotified: false,
  hints: [],
  diagnostics: [],
};

/** The kinds that may recover during a reconnection, and the ones that cannot, as the architect ruled. */
const RECOVER: ReadonlyArray<readonly [FailedKind, boolean]> = [
  ['unreachable', true],
  ['timeout', true],
  ['authentication', false],
  ['hostKeyChanged', false],
  ['hostKeyRejected', false],
  ['forwardingDisabled', true],
  ['channelClosed', true],
  ['brokenPipe', true],
  ['unknown', true],
  ['unsupportedPlatform', false],
  ['prerequisiteMissing', false],
  ['noServerSource', false],
  ['invalidServerTemplate', false],
  ['licenceDeclined', false],
  ['serverDownload', true],
  ['serverInstall', true],
  ['serverStart', true],
  ['invalidSetting', false],
  ['configFileUnparsable', false],
  ['execServerUnavailable', false],
  ['preconnectFailed', false],
  ['lockTimeout', false],
  ['localBootstrap', false],
  ['retriesExhausted', false],
  ['cancelled', false],
];

const EXEC_SERVER = {useExecServer: true};

describe('which kinds may recover during a reconnection', () => {
  for (const [kind, expected] of RECOVER) {
    it(`${kind} -> ${expected ? 'a reconnection is retryable' : 'a reconnection is not retryable'}`, () => {
      deepStrictEqual(failedWith({kind}, RECONNECTION).retryable, expected);
    });
  }

  it('the table has a row for every kind the tests list', () => {
    deepStrictEqual(
      Object.keys(KIND_MAY_RECOVER).sort(),
      RECOVER.map(([kind]) => kind).sort(),
    );
  });
});

describe('the failure the window gets', () => {
  it('F-2201 AC-22: an unparsable file is a silent, non-retryable failure that our presenter never shows', () => {
    deepStrictEqual(
      failedWith(
        {
          kind: 'configFileUnparsable',
          reason: {text: '/h/.ssh/config: unterminated quote after Host'},
        },
        RECONNECTION,
      ),
      {
        kind: 'configFileUnparsable',
        reason: {text: '/h/.ssh/config: unterminated quote after Host'},
        retryable: false,
        silent: true,
        userAlreadyNotified: false,
        hints: [],
        diagnostics: [],
      },
    );
  });

  it('F-2201 AC-22: only the parse failure is silent', () => {
    deepStrictEqual(
      failedWith(
        {kind: 'invalidSetting', reason: {text: 'the setting: the problem'}},
        RECONNECTION,
      ).silent,
      false,
    );
  });

  it('an initial connect is never retryable, whatever the kind', () => {
    deepStrictEqual(
      failedWith(
        {kind: 'unreachable'},
        {...RECONNECTION, attempt: 1, isReconnection: false},
      ).retryable,
      false,
    );
  });

  it('carries the reason, the notice flag, the hints and the diagnostics it was given', () => {
    deepStrictEqual(
      failedWith(
        {kind: 'timeout', reason: {text: 'No route to host'}},
        {
          ...RECONNECTION,
          userAlreadyNotified: true,
          hints: [],
          diagnostics: ['a line'],
        },
      ),
      {
        kind: 'timeout',
        reason: {text: 'No route to host'},
        retryable: true,
        silent: false,
        userAlreadyNotified: true,
        hints: [],
        diagnostics: ['a line'],
      },
    );
  });

  it('has no reason key when the failure gives none', () => {
    deepStrictEqual(Object.keys(failedWith({kind: 'timeout'}, RECONNECTION)), [
      'kind',
      'retryable',
      'silent',
      'userAlreadyNotified',
      'hints',
      'diagnostics',
    ]);
  });
});

describe('the reconnection limit', () => {
  const ROWS: ReadonlyArray<readonly [number, unknown, boolean]> = [
    [1, 0, false],
    [2, 0, true],
    [2, 1, true],
    [3, 2, true],
    [3, 3, false],
    [9, 8, true],
    [8, 8, false],
    [5, null, false],
    [5, undefined, false],
    [5, 'abc', false],
    [2, -3, true],
    [5, 20, false],
  ];

  for (const [attempt, setting, expected] of ROWS) {
    it(`attempt ${String(attempt)} with a limit of ${String(setting)} -> ${expected ? 'stopped' : 'goes on'}`, () => {
      deepStrictEqual(reconnectionLimitReached(attempt, setting), expected);
    });
  }

  it('a failure at the limit is not retryable, however temporary its kind', () => {
    deepStrictEqual(
      failedWith(
        {kind: 'timeout'},
        {...RECONNECTION, attempt: 3, maximumReconnectionAttempts: 2},
      ).retryable,
      false,
    );
  });
});

/** Every case of every mapper, to sweep for a reason that carries library text. */
const EVERY_CASE: ReadonlyArray<readonly [string, FailureDetail]> = [
  ['channel closed', ofChannel({kind: 'channelClosed', detail: 'gone'})],
  ['channel timeout', ofChannel({kind: 'timeout', detail: 'slow'})],
  ['channel cancelled', ofChannel({kind: 'cancelled', detail: 'stopped'})],
  ['copy tool missing', ofChannel({kind: 'copyToolMissing', detail: 'no scp'})],
  ['copy failed', ofChannel({kind: 'copyFailed', detail: 'denied'})],
  ['channel spawn failed', ofChannel({kind: 'spawnFailed', detail: 'EAGAIN'})],
  ['platform', ofProbe({kind: 'unsupportedPlatform', reported: 'FreeBSD'})],
  [
    'architecture',
    ofProbe({kind: 'unsupportedArch', reported: 'sparc', libc: 'glibc'}),
  ],
  ['probe status', ofProbe({kind: 'probeFailed', status: 'NoBash'})],
  ['probe new status', ofProbe({kind: 'probeFailed', status: 'SomethingNew'})],
  ['unreadable facts', ofProbe({kind: 'unreadableFacts', field: 'os'})],
  ['probe no block', ofProbe({kind: 'noResultBlock'})],
  [
    'probe channel',
    ofProbe({kind: 'channelFailed', failure: {kind: 'timeout', detail: 'x'}}),
  ],
  ['no source', ofPlan({kind: 'noSource'})],
  [
    'placeholder',
    ofPlan({
      kind: 'invalidOverride',
      problem: {kind: 'unknownPlaceholder', name: 'foo'},
    }),
  ],
  [
    'not http',
    ofPlan({
      kind: 'invalidOverride',
      problem: {kind: 'notHttpUrl', value: 'ftp://h/x'},
    }),
  ],
  ['install path', ofPlan({kind: 'invalidInstallPath', reason: 'relative'})],
  ['download', ofTransfer({kind: 'serverDownload', cause: 'downloadFailed'})],
  ['no scp', ofTransfer({kind: 'copyToolMissing'})],
  ['copy stalled', ofTransfer({kind: 'copyStalled'})],
  [
    'local download',
    ofTransfer({
      kind: 'localDownload',
      cause: 'httpStatus',
      detail: 'HTTP 404',
      status: 404,
    }),
  ],
  [
    'download timeout',
    ofTransfer({kind: 'downloadTimeout', reason: 'stalled'}),
  ],
  ['verification', ofTransfer({kind: 'verification', mismatch: 'checksum'})],
  ['unpack', ofTransfer({kind: 'unpack'})],
  ['unpack at a step', ofTransfer({kind: 'unpack', step: 'extract'})],
  ['unpack of a missing program', ofTransfer({kind: 'unpack', missing: 'tar'})],
  [
    'copy',
    ofTransfer({kind: 'copy', failure: {kind: 'copyFailed', detail: 'full'}}),
  ],
  [
    'transfer script',
    ofTransfer({kind: 'scriptFailed', status: 'UnpackFailed'}),
  ],
  [
    'spawn vanished',
    ofConnection({
      kind: 'spawnFailed',
      cause: 'clientVanished',
      detail: 'gone',
    }),
  ],
  [
    'spawn other',
    ofConnection({kind: 'spawnFailed', cause: 'spawnFailed', detail: 'EAGAIN'}),
  ],
  [
    'helper refused',
    ofConnection({kind: 'helperRefused', reason: 'unreadable reply'}),
  ],
  [
    'start script',
    ofStart(
      {kind: 'scriptFailed', status: 'ServerDownloadFailed'},
      EXEC_SERVER,
    ),
  ],
];

describe('a manual bootstrap that could not start (F-2406, ruling-2878-manual-bootstrap)', () => {
  it("7.E1, 7.E2, 7.E7: no archive gives STR:S069 with its path, an unreadable one the file system's text, a Windows host STR:S161", () => {
    deepStrictEqual(
      [
        ofTransfer({
          kind: 'localBootstrap',
          cause: 'missing',
          path: '/home/me/vscode-remote-ssh-bootstrap/vscode-server.tar.gz',
        }),
        ofTransfer({
          kind: 'localBootstrap',
          cause: 'unreadable',
          detail: 'EACCES: permission denied',
        }),
        ofTransfer({kind: 'localBootstrap', cause: 'windowsHost'}),
      ],
      [
        {
          kind: 'localBootstrap',
          reason: {
            id: 'S069',
            values: [
              '/home/me/vscode-remote-ssh-bootstrap/vscode-server.tar.gz',
            ],
          },
          logDetail:
            'no archive at /home/me/vscode-remote-ssh-bootstrap/vscode-server.tar.gz',
        },
        {
          kind: 'localBootstrap',
          reason: {text: 'EACCES: permission denied'},
          logDetail: 'EACCES: permission denied',
        },
        {kind: 'localBootstrap', reason: {id: 'S161'}},
      ],
    );
  });
});

describe('the reading of each library failure (no library text is shown)', () => {
  it('contracts R1: a closed channel gives no reason and logs what the library said', () => {
    deepStrictEqual(
      ofChannel({kind: 'channelClosed', detail: 'the session ended'}),
      {
        kind: 'channelClosed',
        logDetail: 'the session ended',
      },
    );
  });

  it('contracts R1: a timed out channel gives no reason', () => {
    deepStrictEqual(ofChannel({kind: 'timeout', detail: 'no end in time'}), {
      kind: 'timeout',
      logDetail: 'no end in time',
    });
  });

  it('contracts R1: a cancelled channel gives neither reason nor log detail', () => {
    deepStrictEqual(ofChannel({kind: 'cancelled', detail: 'stopped'}), {
      kind: 'cancelled',
    });
  });

  it('contracts R1: a missing copy tool gives no reason and logs the detail', () => {
    deepStrictEqual(ofChannel({kind: 'copyToolMissing', detail: 'no scp'}), {
      kind: 'prerequisiteMissing',
      logDetail: 'no scp',
    });
  });

  it('F-2403 7.E2: a failed copy gives the install reason S075 and logs the detail', () => {
    deepStrictEqual(ofChannel({kind: 'copyFailed', detail: 'x'}), {
      kind: 'serverInstall',
      reason: {id: 'S075'},
      logDetail: 'x',
    });
  });

  it('contracts R1: any other channel failure is unknown, with the detail in the log', () => {
    deepStrictEqual(ofChannel({kind: 'spawnFailed', detail: 'EAGAIN'}), {
      kind: 'unknown',
      logDetail: 'EAGAIN',
    });
  });

  it('contracts R1: an empty detail leaves no log detail', () => {
    deepStrictEqual(ofChannel({kind: 'spawnFailed', detail: ''}), {
      kind: 'unknown',
    });
  });

  it('contracts R1: an unsupported platform gives no reason and logs what the host reported', () => {
    deepStrictEqual(ofProbe({kind: 'unsupportedPlatform', reported: 'aix'}), {
      kind: 'unsupportedPlatform',
      logDetail: 'reported: aix',
    });
  });

  it('#670 R5: an unsupported architecture gives S146 and logs what the host reported', () => {
    deepStrictEqual(
      ofProbe({kind: 'unsupportedArch', reported: 'i686', libc: 'glibc'}),
      {
        kind: 'unsupportedPlatform',
        reason: {id: 'S146'},
        logDetail: 'reported: i686',
      },
    );
  });

  it('contracts R1: an unsupported platform logs what the host reported and gives no reason', () => {
    deepStrictEqual(ofProbe({kind: 'unsupportedPlatform', reported: 'sparc'}), {
      kind: 'unsupportedPlatform',
      logDetail: 'reported: sparc',
    });
  });

  for (const step of ['productTemplate', 'builtInTable'] as const) {
    it(`#670 F-2401 AC-20: a host-side 404 from the ${step} gives S146 and names the token`, () => {
      deepStrictEqual(
        ofTransfer(
          {kind: 'serverDownload', cause: 'downloadFailed', status: 404},
          {step, architecture: 'ppc64le', address: 'https://x.example/a.tgz'},
        ),
        {
          kind: 'unsupportedPlatform',
          reason: {id: 'S146'},
          logDetail: 'no server build for ppc64le at https://x.example/a.tgz',
        },
      );
    });
  }

  for (const [name, failure, step] of [
    [
      'a 404 from the user template',
      {kind: 'serverDownload', cause: 'downloadFailed', status: 404},
      'override',
    ],
    [
      'a 503 from a built-in source',
      {kind: 'serverDownload', cause: 'downloadFailed', status: 503},
      'builtInTable',
    ],
    [
      'a failure with no status',
      {kind: 'serverDownload', cause: 'downloadFailed'},
      'builtInTable',
    ],
    [
      'a 404 with no known step',
      {kind: 'serverDownload', cause: 'downloadFailed', status: 404},
      undefined,
    ],
  ] as const) {
    it(`F-2403 AC-10: ${name} stays the download failure S043`, () => {
      deepStrictEqual(
        ofTransfer(failure, {
          step,
          architecture: 'ppc64le',
          address: 'https://x.example/a.tgz',
        }),
        {
          kind: 'serverDownload',
          reason: {id: 'S043'},
          logDetail: 'downloadFailed',
        },
      );
    });
  }

  it('F-2402 AC-1: a host with no downloader gives the reason S042, and the log keeps the cause', () => {
    deepStrictEqual(
      ofTransfer({kind: 'serverDownload', cause: 'noDownloader'}),
      {
        kind: 'serverDownload',
        reason: {id: 'S042'},
        logDetail: 'noDownloader',
      },
    );
  });

  it('F-3902 rule 5: a 404 without a context (the CLI path) stays the download failure', () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'serverDownload',
        cause: 'downloadFailed',
        status: 404,
      }),
      {
        kind: 'serverDownload',
        reason: {id: 'S043'},
        logDetail: 'downloadFailed',
      },
    );
  });

  it('F-2405 AC-21: a copy that stalled is an unclassified failure with no reason of its own', () => {
    deepStrictEqual(ofTransfer({kind: 'copyStalled'}), {
      kind: 'unknown',
      logDetail: 'the copy to the host stalled',
    });
  });

  it('F-2403 7.E1: a script status of ServerDownloadFailed gives the download reason S043', () => {
    deepStrictEqual(
      ofTransfer({kind: 'scriptFailed', status: 'ServerDownloadFailed'}),
      {
        kind: 'serverDownload',
        reason: {id: 'S043'},
      },
    );
  });

  it('F-2403 7.E1: a script status of NoDownloaderAvailable gives the download reason S043', () => {
    deepStrictEqual(
      ofProbe({kind: 'probeFailed', status: 'NoDownloaderAvailable'}),
      {
        kind: 'serverDownload',
        reason: {id: 'S043'},
      },
    );
  });

  it('F-2403 7.E3: a script status of UnpackFailed gives the install reason S075', () => {
    deepStrictEqual(
      ofTransfer({kind: 'scriptFailed', status: 'UnpackFailed'}),
      {
        kind: 'serverInstall',
        reason: {id: 'S075'},
      },
    );
  });

  it('F-2406 BR-2 (card #2971): a direct install refuses an exec server for the manual bootstrap, else for the setting off, else for the platform', () => {
    deepStrictEqual(
      [
        directInstallRefusal({useExecServer: false, manualBootstrap: true}),
        directInstallRefusal({useExecServer: true, manualBootstrap: true}),
        directInstallRefusal({useExecServer: false, manualBootstrap: false}),
        directInstallRefusal({useExecServer: true, manualBootstrap: false}),
      ],
      [
        EXEC_SERVER_MANUAL_BOOTSTRAP,
        EXEC_SERVER_MANUAL_BOOTSTRAP,
        EXEC_SERVER_SETTING_OFF,
        EXEC_SERVER_NO_CLI,
      ],
    );
  });

  it('F-2409 7.E2: a failed start with useExecServer off gives STR:S135', () => {
    deepStrictEqual(ofStart({kind: 'serverStart'}, {useExecServer: false}), {
      kind: 'serverStart',
      reason: {id: 'S135', values: []},
    });
  });

  it('F-2409 BR-9: a failed start with useExecServer on gives no reason', () => {
    deepStrictEqual(ofStart({kind: 'serverStart'}, EXEC_SERVER), {
      kind: 'serverStart',
    });
  });

  for (const useExecServer of [true, false]) {
    it(`F-2409 6.2: no free port in the range gives STR:S135 with useExecServer ${String(useExecServer)}`, () => {
      deepStrictEqual(
        ofStart({kind: 'serverStart', cause: 'noFreePort'}, {useExecServer}),
        {kind: 'serverStart', reason: {id: 'S135', values: []}},
      );
    });

    it(`F-2409 AC-30: a server that ended for CVE-2020-1416 gives STR:S136 with useExecServer ${String(useExecServer)}`, () => {
      deepStrictEqual(
        ofStart({kind: 'serverStart', cause: 'cveTerminated'}, {useExecServer}),
        {kind: 'serverStart', reason: {id: 'S136', values: []}},
      );
    });
  }

  it('F-2403 7.E3: a script status of CreateInstallDirFailed gives the reason S070 of the install folder (F-2407 AC-11)', () => {
    deepStrictEqual(
      ofStart(
        {kind: 'scriptFailed', status: 'CreateInstallDirFailed'},
        EXEC_SERVER,
      ),
      {
        kind: 'serverInstall',
        reason: {id: 'S070'},
      },
    );
  });

  it('contracts R1: a script status of NoBash stays a missing prerequisite with no reason', () => {
    deepStrictEqual(ofProbe({kind: 'probeFailed', status: 'NoBash'}), {
      kind: 'prerequisiteMissing',
    });
  });

  it('contracts R1: a status word outside the list is unknown', () => {
    deepStrictEqual(ofProbe({kind: 'probeFailed', status: 'SomethingNew'}), {
      kind: 'unknown',
    });
  });

  it('a probe with unreadable facts, no block or a channel failure maps unchanged', () => {
    deepStrictEqual(
      [
        ofProbe({kind: 'unreadableFacts', field: 'os'}),
        ofProbe({kind: 'noResultBlock'}),
        ofProbe({
          kind: 'channelFailed',
          failure: {kind: 'timeout', detail: ''},
        }),
      ],
      [{kind: 'unknown'}, {kind: 'channelClosed'}, {kind: 'timeout'}],
    );
  });

  it('a plan with no source maps to no server source', () => {
    deepStrictEqual(ofPlan({kind: 'noSource'}), {kind: 'noServerSource'});
  });

  it('#299 (athena): an unknown placeholder is named as the user wrote it, braces included', () => {
    deepStrictEqual(
      ofPlan({
        kind: 'invalidOverride',
        problem: {kind: 'unknownPlaceholder', name: 'foo'},
      }).reason,
      {id: 'templateUnknownPlaceholder', values: ['${foo}']},
    );
  });

  it('F-7902 rule 3: an empty placeholder gives the unknown-placeholder wording, the same value form', () => {
    deepStrictEqual(
      ofPlan({
        kind: 'invalidOverride',
        problem: {kind: 'noValue', name: 'quality'},
      }).reason,
      {id: 'templateUnknownPlaceholder', values: ['${quality}']},
    );
  });

  it('#299: a template that is not an http address gives its own reason and keeps the value out of it', () => {
    deepStrictEqual(
      ofPlan({
        kind: 'invalidOverride',
        problem: {kind: 'notHttpUrl', value: 'ftp://h/x'},
      }).reason,
      {id: 'templateNotHttp', values: []},
    );
  });

  it('#299: the value of a template that is not an http address reaches only the log', () => {
    deepStrictEqual(
      ofPlan({
        kind: 'invalidOverride',
        problem: {kind: 'notHttpUrl', value: 'ftp://h/x'},
      }).logDetail?.includes('ftp://h/x'),
      true,
    );
  });

  it('contracts R1: an install path that does not work gives no reason and logs why', () => {
    deepStrictEqual(ofPlan({kind: 'invalidInstallPath', reason: 'relative'}), {
      kind: 'invalidSetting',
      logDetail: 'relative',
    });
  });

  it('F-2403 7.E1: a server download that failed gives S043 and logs the cause', () => {
    deepStrictEqual(ofTransfer({kind: 'serverDownload', cause: 'tooLarge'}), {
      kind: 'serverDownload',
      reason: {id: 'S043'},
      logDetail: 'tooLarge',
    });
  });

  it('F-2405 AC-11: a client download that failed on the network gives S071 with "Failed to fetch"', () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'localDownload',
        cause: 'network',
        detail: 'fetch failed',
      }),
      {
        kind: 'serverDownload',
        reason: {id: 'S071', values: ['Failed to fetch']},
        logDetail: 'fetch failed',
      },
    );
  });

  it('F-2405 AC-12: a client download answered 404 gives S071 with "Server returned 404"', () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'localDownload',
        cause: 'httpStatus',
        detail: 'HTTP 404',
        status: 404,
      }),
      {
        kind: 'serverDownload',
        reason: {id: 'S071', values: ['Server returned 404']},
        logDetail: 'HTTP 404',
      },
    );
  });

  it('server-23: a source that asks for credentials gives S071 with the detail, which starts with the status', () => {
    const detail =
      'Server returned 401: the source at files.example.invalid asks for credentials.';
    deepStrictEqual(
      ofTransfer({
        kind: 'localDownload',
        cause: 'unauthorized',
        detail,
        status: 401,
      }),
      {
        kind: 'serverDownload',
        reason: {id: 'S071', values: [detail]},
        logDetail: detail,
      },
    );
  });

  it("F-2405 AC-13: a client file that could not be written gives S071 with the file system's text", () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'localDownload',
        cause: 'clientFile',
        detail: "EACCES: permission denied, open '/tmp/x'",
      }),
      {
        kind: 'serverDownload',
        reason: {
          id: 'S071',
          values: ["EACCES: permission denied, open '/tmp/x'"],
        },
        logDetail: "EACCES: permission denied, open '/tmp/x'",
      },
    );
  });

  it('F-2403 7.E1: a download that timed out gives S043 and logs the reason', () => {
    deepStrictEqual(ofTransfer({kind: 'downloadTimeout', reason: 'stalled'}), {
      kind: 'serverDownload',
      reason: {id: 'S043'},
      logDetail: 'stalled',
    });
  });

  it('F-2403 7.E1: a download that failed verification gives S043 and logs the mismatch', () => {
    deepStrictEqual(ofTransfer({kind: 'verification', mismatch: 'checksum'}), {
      kind: 'serverDownload',
      reason: {id: 'S043'},
      logDetail: 'checksum',
    });
  });

  it('F-2403 7.E2: an unpack that failed gives the install reason S075 and logs the unpack', () => {
    deepStrictEqual(ofTransfer({kind: 'unpack'}), {
      kind: 'serverInstall',
      reason: {id: 'S075'},
      logDetail: 'unpack',
    });
  });

  it("F-0503 7.E2 (card #4322): an unpack that failed at a step logs the step, the exit, the free space and the tool's text, and keeps S075", () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'unpack',
        step: 'extract',
        status: 2,
        freeKilobytes: 18432,
        error: 'gzip: stdin: unexpected end of file',
      }),
      {
        kind: 'serverInstall',
        reason: {id: 'S075'},
        logDetail:
          'unpack (extract, exit 2, 18432 KiB free): gzip: stdin: unexpected end of file',
      },
    );
  });

  it('F-2402 7.E3: an unpack that stopped for a program the host lacks gives the install reason S075 as well, with the program left to the hint', () => {
    deepStrictEqual(ofTransfer({kind: 'unpack', missing: 'tar'}), {
      kind: 'serverInstall',
      reason: {id: 'S075'},
      logDetail: 'unpack (missing tar)',
    });
  });

  it('F-2403 7.E2: a copy that failed during the transfer gives S075 and logs the detail', () => {
    deepStrictEqual(
      ofTransfer({kind: 'copy', failure: {kind: 'copyFailed', detail: 'full'}}),
      {kind: 'serverInstall', reason: {id: 'S075'}, logDetail: 'full'},
    );
  });

  it('a transfer that is cancelled, out of retries or without a result block maps unchanged', () => {
    deepStrictEqual(
      [
        ofTransfer({kind: 'cancelled'}),
        ofTransfer({kind: 'noResultBlock'}),
        ofTransfer({
          kind: 'channelFailed',
          failure: {kind: 'channelClosed', detail: ''},
        }),
      ],
      [{kind: 'cancelled'}, {kind: 'channelClosed'}, {kind: 'channelClosed'}],
    );
  });

  it('a start: port range, server, facts, prerequisites, retries, script status, no block, channel', () => {
    deepStrictEqual(
      [
        ofStart({kind: 'invalidPortRange'}, EXEC_SERVER),
        ofStart({kind: 'serverStart'}, EXEC_SERVER),
        ofStart({kind: 'unreadableServerFacts'}, EXEC_SERVER),
        ofStart({kind: 'prerequisitesMissing', detail: ''}, EXEC_SERVER),
        ofStart({kind: 'scriptFailed', status: 'LockBusy'}, EXEC_SERVER),
        ofStart({kind: 'noResultBlock'}, EXEC_SERVER),
        ofStart(
          {
            kind: 'channelFailed',
            failure: {kind: 'cancelled', detail: ''},
          },
          EXEC_SERVER,
        ),
      ],
      [
        {kind: 'invalidSetting'},
        {kind: 'serverStart'},
        {kind: 'serverStart'},
        {kind: 'prerequisiteMissing', reason: {id: 'S144'}},
        {kind: 'retriesExhausted'},
        {kind: 'channelClosed'},
        {kind: 'cancelled'},
      ],
    );
  });

  it('F-2401 7.E1: a prerequisites failure keeps the helper’s lines for the log and gives the reason S144', () => {
    deepStrictEqual(
      ofStart(
        {kind: 'prerequisitesMissing', detail: 'Warning: Missing GLIBC'},
        EXEC_SERVER,
      ),
      {
        kind: 'prerequisiteMissing',
        reason: {id: 'S144'},
        logDetail: 'Warning: Missing GLIBC',
      },
    );
  });

  it('F-6302 AC-5 (con3-alpine-failure): a missing library found before the unpack is the same prerequisite failure, with the host’s text for the log and the reason S144', () => {
    deepStrictEqual(
      ofTransfer({
        kind: 'hostLibraryMissing',
        detail: 'libstdc++ is missing',
      }),
      {
        kind: 'prerequisiteMissing',
        reason: {id: 'S144'},
        logDetail: 'libstdc++ is missing',
      },
    );
  });

  it('#668 R2: a script failure with a write failure logs the path and the error, with the install reason', () => {
    const failure = {
      kind: 'scriptFailed' as const,
      status: 'CreateInstallDirFailed' as const,
      writeFailure: {path: '/p', error: 'Permission denied'},
    };
    deepStrictEqual(
      [ofTransfer(failure), ofStart(failure, EXEC_SERVER)],
      Array.from({length: 2}, () => ({
        kind: 'serverInstall',
        reason: {id: 'S070'},
        logDetail: 'cannot write /p: Permission denied',
      })),
    );
  });

  for (const [name, lockInTemporary, hinted] of [
    ['false', false, true],
    ['true', true, false],
    ['absent', undefined, false],
  ] as const) {
    it(`#668 R7: a write failure with lockInTemporary ${name} ${hinted ? 'adds' : 'leaves out'} the lockfilesInTmp hint`, () => {
      const detail = ofStart(
        {
          kind: 'scriptFailed',
          status: 'CreateInstallDirFailed',
          writeFailure: {
            path: '/h/lock',
            error: 'Is a directory',
            ...(lockInTemporary === undefined ? {} : {lockInTemporary}),
          },
        },
        EXEC_SERVER,
      );
      deepStrictEqual(
        [detail.reason, detail.logDetail?.split('\n')],
        [
          {id: 'S070'},
          hinted
            ? [
                'cannot write /h/lock: Is a directory',
                "The host lock file can't be used here. On a distributed file system such as NFS or AFS, setting remote.SSH.lockfilesInTmp to true keeps the lock in /tmp.",
              ]
            : ['cannot write /h/lock: Is a directory'],
        ],
      );
    });
  }

  it('#668 R2: CreateInstallDirFailed without a write failure keeps the install reason alone', () => {
    deepStrictEqual(
      ofStart(
        {kind: 'scriptFailed', status: 'CreateInstallDirFailed'},
        EXEC_SERVER,
      ),
      {kind: 'serverInstall', reason: {id: 'S070'}},
    );
  });

  for (const [name, lockPath, text] of [
    [
      'with the lock file',
      '/h/lock',
      'the host lock /h/lock was still held after 30 attempts',
    ],
    ['without it', undefined, 'the host lock was still held after 30 attempts'],
  ] as const) {
    it(`#668 R5: retries exhausted ${name} logs the attempts`, () => {
      const exhausted = {
        kind: 'retriesExhausted' as const,
        attempts: 30,
        ...(lockPath === undefined ? {} : {lockPath}),
      };
      deepStrictEqual(
        [ofTransfer(exhausted), ofStart(exhausted, EXEC_SERVER)],
        Array.from({length: 2}, () => ({
          kind: 'retriesExhausted',
          logDetail: text,
        })),
      );
    });
  }

  it('#253 Q10: a lease on the helper: cancelled, unreachable endpoint, helper that did not start', () => {
    deepStrictEqual(
      [
        ofAcquire('cancelled'),
        ofAcquire('endpointUnreachable'),
        ofAcquire('spawnFailed'),
      ],
      [{kind: 'cancelled'}, {kind: 'unknown'}, {kind: 'unknown'}],
    );
  });

  it("contracts R1: a login failure keeps the reason ssh gave, which is ssh's own words", () => {
    deepStrictEqual(
      ofConnection({
        kind: 'loginFailed',
        failure: 'authentication',
        reason: {text: 'denied'},
        hints: [],
      }),
      {kind: 'authentication', reason: {text: 'denied'}, hints: []},
    );
  });

  it("connect-64: a failed shared login keeps ssh's exit status for the log, and a signal as null", () => {
    deepStrictEqual(
      [
        ofConnection({
          kind: 'loginFailed',
          failure: 'unknown',
          hints: [],
          exitStatus: 255,
        }),
        ofConnection({
          kind: 'loginFailed',
          failure: 'unknown',
          hints: [],
          exitStatus: null,
        }),
      ],
      [
        {kind: 'unknown', hints: [], sshExitStatus: 255},
        {kind: 'unknown', hints: [], sshExitStatus: null},
      ],
    );
  });

  it("F-2704 AC-11: a shared login that fails as a timeout, with no reason of ssh's, gets the connect wait's reason", () => {
    deepStrictEqual(
      ofConnection({
        kind: 'loginFailed',
        failure: 'timeout',
        hints: [],
        exitStatus: 255,
      }),
      {
        kind: 'timeout',
        reason: {id: 'sshTimedOut'},
        hints: [],
        sshExitStatus: 255,
      },
    );
  });

  it('F-2704 AC-25: a login failure with a detail from the helper has it in the log only', () => {
    deepStrictEqual(
      ofConnection({
        kind: 'loginFailed',
        failure: 'unknown',
        hints: [],
        detail: 'the SSH session ended before the host reported its platform',
      }),
      {
        kind: 'unknown',
        hints: [],
        logDetail:
          'the SSH session ended before the host reported its platform',
      },
    );
  });

  it('a login failure with no reason has none', () => {
    deepStrictEqual(
      ofConnection({kind: 'loginFailed', failure: 'unreachable', hints: []}),
      {kind: 'unreachable', hints: []},
    );
  });

  it('contracts R1: an ssh that vanished is a missing prerequisite with the detail in the log only', () => {
    deepStrictEqual(
      ofConnection({
        kind: 'spawnFailed',
        cause: 'clientVanished',
        detail: 'ssh is gone',
      }),
      {kind: 'prerequisiteMissing', logDetail: 'ssh is gone'},
    );
  });

  it('contracts R1: an ssh that could not be started is unknown with the detail in the log only', () => {
    deepStrictEqual(
      ofConnection({
        kind: 'spawnFailed',
        cause: 'spawnFailed',
        detail: 'EAGAIN',
      }),
      {kind: 'unknown', logDetail: 'EAGAIN'},
    );
  });

  it('contracts R1: a refused helper is unknown with the reason in the log only', () => {
    deepStrictEqual(
      ofConnection({kind: 'helperRefused', reason: 'unreadable reply'}),
      {kind: 'unknown', logDetail: 'unreadable reply'},
    );
  });

  it('F-2105 7.E3: the shared connection\'s own wait gives the reason "Connecting with SSH timed out"', () => {
    deepStrictEqual(ofConnection({kind: 'timeout'}), {
      kind: 'timeout',
      reason: {id: 'sshTimedOut'},
    });
  });

  it('a lost transport, a gone helper and a cancel map unchanged, and a timeout gets its reason (connect-50)', () => {
    deepStrictEqual(
      [
        ofConnection({kind: 'transportLost'}),
        ofConnection({kind: 'helperGone'}),
        ofConnection({kind: 'timeout'}),
        ofConnection({kind: 'cancelled'}),
      ],
      [
        {kind: 'channelClosed'},
        {kind: 'channelClosed'},
        {kind: 'timeout', reason: {id: 'sshTimedOut'}},
        {kind: 'cancelled'},
      ],
    );
  });

  for (const [name, detail] of EVERY_CASE) {
    it(`R-29: ${name} has no reason that carries text`, () => {
      deepStrictEqual(
        detail.reason !== undefined && 'text' in detail.reason,
        false,
      );
    });
  }
});
