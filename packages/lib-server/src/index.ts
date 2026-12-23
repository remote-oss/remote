/**
 * @fileoverview lib-server: the editor's server on a host, installed and started through a host
 * channel. A package hands the library one flat policy record per extension; the library never
 * branches on which extension calls it.
 */

export {
  type Cleanup,
  type DownloadPlacement,
  type ExtraStartOption,
  type InstallMode,
  type Prefetch,
  type PolicyProblem,
  type RequirementsCheck,
  type ServerPolicyRecord,
  type Verification,
} from './policy/record.ts';
export {
  CONTAINERS_POLICY,
  type LocalDownloadMode,
  SSH_POLICY,
  sshPolicyFor,
  wslPolicy,
} from './policy/rows.ts';
export {validatePolicyRecord} from './policy/validate.ts';
export {
  type ResultBlock,
  type ScriptStatus,
  parseResult,
  factOfLine,
  LAUNCHING_LINE,
  RESULT_BEGIN,
  RESULT_END,
} from './scripts/result-block.ts';
export {
  type ProgressLine,
  type ProgressStep,
  parseProgressLine,
  progressLines,
  PROGRESS_PREFIX,
} from './scripts/progress-line.ts';
export {
  type BootstrapRequest,
  type ProxyVariables,
  type ScriptParameters,
  type ScriptStep,
  scriptFor,
  type StartParameters,
  type StepwiseAction,
} from './scripts/bootstrap.ts';
export {
  type HostArchitecture,
  type ProbedHost,
  type ProbeFailure,
  type ProbeOutcome,
  probe,
  templatePlatformOf,
} from './lifecycle/probe.ts';
export {type StepOptions, type StepRun, runStep} from './lifecycle/run-step.ts';
export {
  cleanup,
  kill,
  type MaintenanceOutcome,
  uninstall,
} from './lifecycle/maintenance.ts';
export {heldServer, type HeldServerOutcome} from './lifecycle/held-server.ts';
export {
  plan,
  planSourceOf,
  type ExistingLayout,
  type HostFacts,
  type Plan,
  type PlanFailure,
  type PlanInput,
  type PlanNote,
  serverDataFolderOf,
} from './install/plan.ts';
export {
  exactEntry,
  hostAlias,
  type HostTarget,
  type InstallFolder,
  installFolderFor,
} from './install/install-folder.ts';
export {
  type ExtensionResult,
  type ExtensionsNotRun,
  type ExtensionsOutcome,
  installExtensions,
  isExtensionIdentifier,
  keptExtensions,
} from './lifecycle/extensions.ts';
export {
  type HostLockLoop,
  insideSessionLine,
  isAcceptedBindHost,
  rangeProblem,
  type RuntimeDependencies,
  type RuntimeOptions,
  serverPort,
  startOrReuse,
  type StartedServer,
  type StartFailure,
  type StartNotice,
  type StartOutcome,
} from './lifecycle/runtime.ts';
export {
  type AcceptanceStore,
  acceptanceKey,
  classifyServerLicence,
  ensureAccepted,
  type GateOutcome,
  type LicenceClassification,
  type LicenceModal,
  type LicenceTerms,
  type ModalAnswer,
} from './gate/licence-gate.ts';
export {answeredOrAborted, filled, type Translate} from './gate/dialog-text.ts';
export {
  type LicenceDialogPort,
  type LicenceNames,
  licenceModalOf,
} from './gate/licence-modal.ts';
export {
  openSettingLabel,
  SERVER_SOURCE_TEMPLATES,
  type ServerSourceNames,
  serverSourceText,
} from './gate/server-source-dialogs.ts';
export {
  type AcceptanceState,
  acceptanceStoreOf,
} from './gate/acceptance-store.ts';
export {
  type Clock,
  type ClientLockOptions,
  clientLockPath,
  type LockFilePort,
  lockIdFor,
  withClientLock,
} from './locks/client-lock.ts';
export {type NodeLockFiles, nodeLockFiles} from './locks/node-lock-files.ts';
export {type HostLockStep, hostLockLoop} from './locks/host-lock-loop.ts';
export type {
  ClientFilePort,
  CredentialsPort,
  DownloadBounds,
  DownloadFacts,
  DownloadFailureCause,
  DownloadPort,
  DownloadRequest,
  DownloadResult,
  RelayOutcome,
  RelayRequest,
  RelaySink,
} from './transfer/ports.ts';
export {
  addressForLog,
  type ArchiveCache,
  type ArchiveRelay,
  type KeptArchiveHashes,
  DISCARD_DEADLINE_MILLISECONDS,
  type DownloadPlan,
  relayArchive,
  stepwiseTransfer,
  transfer,
  type TransferDependencies,
  type TransferFailure,
  type TransferInput,
  type TransferOutcome,
  type TransferPhase,
  unpackDetailOf,
} from './transfer/transfer.ts';
export {
  type HashMemento,
  keptArchiveHashesOf,
} from './transfer/kept-archive-hashes.ts';
export {
  type CliInstallOutcome,
  type CliPlacement,
  type CliServerSource,
  type CliStopOutcome,
  installCli,
  startCli,
  stopCli,
  stopCliScript,
} from './lifecycle/cli.ts';
export {proxyVariableText} from './proxy-variable-text.ts';
export {
  type ProductKeys,
  cacheFolders,
  archiveKeyOf,
  clientArchiveFolder,
  isFromSameGallery,
} from './cache/folders.ts';
export {
  type CliMode,
  type CliModeInput,
  cliArchiveTemplateVariables,
  decideCliMode,
  type DirectReason,
} from './cli-path/decision.ts';
export {CLI_PLATFORMS} from './cli-path/platforms.ts';
export {type CliServeError, parseCliServeError} from './cli-path/cli-output.ts';
export {downloadPortOf, type HttpGet} from './transfer/http-download.ts';
export {CLIENT_DOWNLOAD_BOUNDS} from './policy/bounds.ts';
export {nodeClientFiles, sha256Of} from './transfer/node-files.ts';
export {nodeCredentialsPort} from './transfer/node-netrc.ts';
export {hostLockLoopOf, type LockWait} from './transfer/lock-loop.ts';
export {
  type ByteStream,
  type CliControl,
  type CliControlFailure,
  type CliServeParams,
  type CliSocket,
  type DelegatedDownload,
  openCliControl,
  type ServerLogLine,
} from './cli-control/client.ts';
export {
  type CliConnection,
  type CliDirectoryEntry,
  type CliDone,
  type CliEnvironment,
  type CliExit,
  type CliFileKind,
  type CliFileStat,
  type CliMethods,
  type CliSpawned,
  type CliSpawnParams,
} from './cli-control/control-methods.ts';
export {
  EXEC_FILE_TYPE,
  type ExecConnection,
  type ExecDirectoryEntry,
  type ExecDisposable,
  type ExecEnvironment,
  type ExecFileStat,
  type ExecFileSystem,
  type ExecProcessExit,
  type ExecReadStream,
  type ExecServer,
  ExecServerFailure,
  type ExecSpawnedCommand,
  type ExecSpawnOptions,
  type ExecWriteStream,
  execServerOf,
  type WatchedExecServer,
  watchedExecServer,
} from './cli-control/exec-server.ts';
export {endTree, execServerChannel} from './cli-control/exec-host-channel.ts';
export {
  type HostProcess,
  type HostSpawn,
  type HostSpawnRequest,
  REPORTING_SCRIPT,
  spawnOnHost,
} from './cli-control/host-process.ts';
export {
  agentHostLogOf,
  cliServerFolderOf,
  type S045Event,
  s045EventOf,
  s045EventOfAgentHostLine,
  s045EventOfPhase,
} from './cli-control/progress.ts';
