/**
 * @fileoverview D7's `ensureServer`: the order of the server's sources from the probe's facts to a server in the
 * distribution. It plans (an installed server of the client's commit is reused even with no source), resolves where the
 * server comes from, stops with the facts of a dialog when there is no usable source (nothing is written beyond the
 * probe), asks the licence question before any cache read, download or reuse that needs it, and then transfers the
 * archive through the kept cache of the Windows side. The probe itself is the connect's step before this one.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {
  type ArchiveResolution,
  type LicenceFacts,
  type OverrideValue,
  type ProductProfile,
  type TemplateProblem,
  OVERRIDE_POLICIES,
  resolveServerArchive,
} from 'lib-product';
import {
  type AcceptanceStore,
  type ArchiveCache,
  type ClientFilePort,
  classifyServerLicence,
  type CredentialsPort,
  type DownloadBounds,
  type DownloadPort,
  ensureAccepted,
  type HostLockLoop,
  type LicenceModal,
  plan,
  type ProbedHost,
  type ServerPolicyRecord,
  templatePlatformOf,
  transfer,
  type TransferFailure,
  type TransferInput,
  type TransferOutcome,
  type TransferPhase,
} from 'lib-server';
import path from 'node:path';
import {
  cacheEntryName,
  cacheFolderOf,
  type WslServerPlatform,
} from './cache-entry.ts';

/** What `ensureServer` is asked, from the connect and the probe. */
export interface EnsureServerInput {
  profile: ProductProfile;
  /** The probe's facts of the distribution. */
  host: ProbedHost;
  /** The name of the server's data folder under the user's home and the launcher in its tree, from the product. */
  serverDataFolderName: string;
  launcher: string;
  /** `%USERPROFILE%`, the root of the Windows-side cache. */
  windowsHome: string;
  /** `remote.WSL.serverDownloadUrlTemplate` with the layer it was read from, when one is set. */
  override: OverrideValue | undefined;
  /** The client's temporary folder, where a partial download waits. */
  clientFolder: string;
  cancellation: AbortSignal;
}

/** What `ensureServer` reaches for: the policy, the stores and ports of the connect, and the transfer itself. */
export interface EnsureServerDependencies {
  policy: ServerPolicyRecord;
  store: AcceptanceStore;
  modal: LicenceModal;
  channel: HostChannel;
  download: DownloadPort;
  credentials: CredentialsPort;
  files: ClientFilePort;
  lockLoop: HostLockLoop;
  logger: Logger;
  downloadBounds: DownloadBounds;
  /** The kept archives' recorded hashes, with the cache the policy says. */
  hashes: Extract<ArchiveCache, {kind: 'kept'}>['hashes'];
  /** The script parameters of the install, with the address and the archive's place filled in by the transfer. */
  installParameters: TransferInput['parameters'];
  newTemporaryToken: () => string;
  discardDeadlineMilliseconds: number;
  onPhase: (phase: TransferPhase) => void;
  /** The transfer of lib-server; a row substitutes its own. */
  runTransfer?: typeof transfer;
}

/** How `ensureServer` ended. */
export type EnsureServerOutcome =
  /** The editor knows no download location and the user set none: the dialog of the missing download location; nothing was written. */
  | {kind: 'noSource'; applicationName: string; settingKey: string}
  /** The user's template cannot be used: the same dialog, with the problem. */
  | {kind: 'invalidTemplate'; settingKey: string; problem: TemplateProblem}
  | {kind: 'licenceDeclined'}
  | {kind: 'cancelled'}
  /** The server of the commit was there; `acceptanceFlag` says whether the start passes the licence switch. */
  | {kind: 'reused'; installFolder: string; acceptanceFlag: boolean}
  | {
      kind: 'installed';
      installFolder: string;
      acceptanceFlag: boolean;
      fromCache: boolean;
    }
  | {kind: 'failed'; failure: TransferFailure};

/** The platform token of the cache entry names: the probe's architecture and musl test. */
function cachePlatformOf(host: ProbedHost): WslServerPlatform {
  if (host.libc === 'musl') {
    return 'linux-alpine';
  }
  return host.architecture === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

/** The licence facts of a resolution, or of a reuse. */
function licenceFactsOf(
  profile: ProductProfile,
  resolution: ArchiveResolution,
  downloading: boolean,
): LicenceFacts {
  const base = {
    serverLicenseEmpty: profile.serverLicense.length === 0,
    updateUrl: profile.updateUrl,
  };
  return downloading && resolution.kind === 'resolved'
    ? {...base, step: resolution.step, downloadUrl: resolution.address}
    : {...base, step: 'reuse'};
}

/**
 * Makes sure the distribution holds the server of the client's commit, in the order of the brief: the plan (reuse
 * first), the source, the dialog's facts when there is none, the licence, then the cache and the transfer.
 */
export async function ensureServer(
  input: EnsureServerInput,
  dependencies: EnsureServerDependencies,
): Promise<EnsureServerOutcome> {
  const {profile, host} = input;
  const platform = templatePlatformOf(host);
  const resolution = resolveServerArchive(
    profile,
    platform,
    OVERRIDE_POLICIES['remote-wsl'] ?? failMissingPolicy(),
    input.override,
  );
  const planned = plan({
    facts: {
      ...platform,
      homeFolder: host.home,
      existingLayouts: host.installed
        ? [{kind: 'bin', commit: profile.commit, path: host.installFolder}]
        : [],
    },
    commit: profile.commit,
    serverDataFolderName: input.serverDataFolderName,
    launcher: input.launcher,
    installPathSetting: undefined,
    placement: dependencies.policy.downloadPlacement,
    useExecServerSetting: false,
    source:
      resolution.kind === 'resolved'
        ? {
            kind: 'resolved',
            address: resolution.address,
            redirect: resolution.redirect,
          }
        : resolution.kind === 'noSource'
          ? {kind: 'noSource'}
          : {kind: 'invalidOverride', problem: resolution.problem},
  });
  if ('failure' in planned) {
    return planned.failure.kind === 'invalidOverride'
      ? {
          kind: 'invalidTemplate',
          settingKey:
            resolution.kind === 'invalidOverride' ? resolution.settingKey : '',
          problem: planned.failure.problem,
        }
      : {
          kind: 'noSource',
          applicationName: profile.applicationName,
          settingKey:
            resolution.kind === 'noSource' ? resolution.settingKey : '',
        };
  }
  const downloadPlan = planned.plan;
  const classification = classifyServerLicence(
    licenceFactsOf(profile, resolution, downloadPlan.kind === 'download'),
    {
      serverLicenseEmpty: profile.serverLicense.length === 0,
      serverLicenseUrl: profile.serverLicenseUrl,
    },
  );
  const gate = await ensureAccepted(
    classification,
    dependencies.store,
    dependencies.modal,
    dependencies.logger,
    input.cancellation,
  );
  if (gate.kind !== 'cleared') {
    return {kind: gate.kind};
  }
  if (downloadPlan.kind !== 'download') {
    return {
      kind: 'reused',
      installFolder: host.installFolder,
      acceptanceFlag: gate.acceptanceFlag,
    };
  }
  const outcome: TransferOutcome = await (dependencies.runTransfer ?? transfer)(
    {
      plan: downloadPlan,
      parameters: dependencies.installParameters,
      clientFolder: input.clientFolder,
      cache: {
        kind: 'kept',
        archivePath: path.win32.join(
          cacheFolderOf(input.windowsHome, profile),
          cacheEntryName(
            downloadPlan.address,
            cachePlatformOf(host),
            profile.quality,
          ),
        ),
        hashes: dependencies.hashes,
      },
      downloadBounds: dependencies.downloadBounds,
      temporaryToken: dependencies.newTemporaryToken(),
      verification: dependencies.policy.verification,
      hostFolder: host.temporaryFolder,
      cancellation: input.cancellation,
      discardDeadlineMilliseconds: dependencies.discardDeadlineMilliseconds,
    },
    {
      channel: dependencies.channel,
      download: dependencies.download,
      credentials: dependencies.credentials,
      files: dependencies.files,
      lockLoop: dependencies.lockLoop,
      logger: dependencies.logger,
      onPhase: dependencies.onPhase,
    },
  );
  return outcome.kind === 'failed'
    ? outcome
    : {
        kind: 'installed',
        installFolder: outcome.installFolder,
        acceptanceFlag: gate.acceptanceFlag,
        fromCache: outcome.fromCache === true,
      };
}

/** The override policy of Remote - WSL is part of lib-product: its absence is a defect. */
function failMissingPolicy(): never {
  throw new Error('lib-product has no override policy for remote-wsl');
}
