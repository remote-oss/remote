import type {ServerPolicyRecord} from './record.ts';

function deepFreeze(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
}

// Freeze the record and its nested objects; the shipped rows must be safe to share read-only.
function frozen(record: ServerPolicyRecord): ServerPolicyRecord {
  deepFreeze(record);
  return record;
}

/** How long Remote - SSH waits without progress on a client download or on the copy to the host. */
const SSH_STALL_MILLISECONDS = 30 * 1000;

/** The SSH policy: the host downloads the archive, nothing is cached, and five installs are kept. */
export const SSH_POLICY: ServerPolicyRecord = frozen({
  downloadPlacement: {kind: 'hostFirst', mode: 'auto'},
  cache: 'none',
  verification: ['none'],
  environmentSetup: undefined,
  requirementsCheck: 'bundledHelper',
  allowedExtraStartOptions: [],
  extensionEntries: 'identifiersOnly',
  installUmask: 'inherit',
  cleanup: {kind: 'keepNewest', count: 5},
  installMode: 'singleScript',
  prefetch: {kind: 'none'},
  downloadStallMilliseconds: SSH_STALL_MILLISECONDS,
  transferStallMilliseconds: SSH_STALL_MILLISECONDS,
});

/**
 * Where Remote - SSH may download the server archive: `remote.SSH.localServerDownload`'s values, `manualBootstrap`
 * for its undeclared value `manual-bootstrap`, where nothing is downloaded and the user's own archive is copied.
 */
export type LocalDownloadMode = 'auto' | 'always' | 'off' | 'manualBootstrap';

/** The SSH policy with the download placement of `mode`; every other field is the SSH policy's. */
export function sshPolicyFor(mode: LocalDownloadMode): ServerPolicyRecord {
  return frozen({
    ...SSH_POLICY,
    downloadPlacement: {kind: 'hostFirst', mode},
  });
}

/**
 * The containers policy: the client downloads and keeps the archive and copies it into the container; one window never
 * removes another commit's server from the shared volume.
 */
export const CONTAINERS_POLICY: ServerPolicyRecord = frozen({
  downloadPlacement: {kind: 'clientOnly'},
  cache: 'kept',
  verification: ['none'],
  environmentSetup: undefined,
  requirementsCheck: 'bundledHelper',
  allowedExtraStartOptions: ['useHostProxy', 'forceDisableUserEnv'],
  extensionEntries: 'asWritten',
  installUmask: '022',
  cleanup: {kind: 'onlyCurrentKeepLeftovers'},
  installMode: 'singleScript',
  prefetch: {kind: 'none'},
  downloadStallMilliseconds: 60 * 1000,
  transferStallMilliseconds: undefined,
});

const WSL_PREFETCH_SETTING_KEY = 'remote.WSL.downloadInBackground';

/**
 * The WSL policy: a silent download in the distro after the client, the distro's environment
 * setup, and the background download for the next product update. The install mode, the cleanup that goes with it
 * and the requirements check (none in the stepwise mode, which runs no compatibility check) come from the extension's
 * script-less startup setting.
 */
export function wslPolicy(input: {
  scriptLessStartup: boolean;
  environmentSetupPath: string | undefined;
}): ServerPolicyRecord {
  const scriptLess = input.scriptLessStartup;
  const record: ServerPolicyRecord = {
    downloadPlacement: {kind: 'clientFirstThenHost'},
    cache: 'kept',
    verification: ['headerHash', 'lengthOnly'],
    environmentSetup: input.environmentSetupPath,
    requirementsCheck: scriptLess ? 'none' : 'bundledHelperPlusAlpineProbe',
    allowedExtraStartOptions: [
      'fileWatcherPolling',
      'useHostProxy',
      'disableTelemetry',
    ],
    extensionEntries: 'identifiersOnly',
    installUmask: 'inherit',
    cleanup: scriptLess
      ? {kind: 'onlyCurrentRemoveLeftovers'}
      : {kind: 'onlyCurrentKeepLeftovers'},
    installMode: scriptLess ? 'stepwise' : 'singleScript',
    prefetch: {
      kind: 'onProductUpdate',
      settingKey: WSL_PREFETCH_SETTING_KEY,
      feedCheckIntervalMilliseconds: 3600000,
      platformWindowDays: 14,
      licence: 'skipUnaccepted',
    },
    downloadStallMilliseconds: 60 * 1000,
    transferStallMilliseconds: undefined,
  };
  return frozen(record);
}
