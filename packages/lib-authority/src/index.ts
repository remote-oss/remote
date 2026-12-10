/**
 * @fileoverview The library's contract: one codec per authority family, the registry that decodes an authority at
 * its first `+`, the opener commands, and the mapping a failure gives core.
 */
export type {
  Codec,
  ContainerTarget,
  DecodedOrMalformed,
  DecodedTarget,
  Family,
  MalformedAuthority,
  SshTarget,
  TunnelTarget,
  WslTarget,
} from './codecs/types.ts';
export type {ContainerFamily} from './codecs/container.ts';
export {containerCodec} from './codecs/container.ts';
export type {OuterCodec} from './codecs/outer-hop.ts';
export {sshRemoteCodec} from './codecs/ssh-remote.ts';
export {tunnelCodec} from './codecs/tunnel.ts';
export {decodeAuthority, encodeAuthority, wslCodec} from './codecs/registry.ts';
export type {
  Connected,
  Failed,
  FailureHint,
  FailureReason,
  FilledString,
  ReasonString,
  ReasonValue,
} from './connector/results.ts';
export {
  type ProbeApi,
  type ProbeRequest,
  type ProposalName,
  type ProposalProbe,
  type ProposalState,
  probeProposals,
} from './gate/probe.ts';
export {probeApiOf} from './gate/vscode-api.ts';
export {
  type LabelFormatterHost,
  type LabelRegistration,
  registerAuthorityLabel,
  registerLabel,
  type ResourceLabelFormatter,
} from './labels/formatter.ts';
export {
  argvEntryList,
  decide,
  type GateDecision,
  type GateInput,
  type ProbeReport,
  type ProbeResult,
} from './gate/decisions.ts';
export {
  type Applied,
  type ConnectionEvent,
  type ConnectionState,
  ConnectionTracker,
  type CurrentConnection,
  type LastResolve,
} from './resolver/connection-state.ts';
export {
  type InteractionOutcome,
  type RestartAnswer,
  runSetup,
  type SetupAnswer,
  type SetupFlags,
  type SetupNotice,
  type SetupPorts,
  type SetupRun,
  type WindowClaim,
} from './gate/setup.ts';
export {CLAIM_COMMAND, type ClaimHost, windowClaimOf} from './gate/claim.ts';

export type {OpenCommand, OpenTarget, PathKind} from './opener/arguments.ts';
export {openLocalCommand, openRemoteCommand} from './opener/arguments.ts';
export type {FailedLike, ResolverOutcome} from './resolver/failure-mapping.ts';
export {mapFailure} from './resolver/failure-mapping.ts';
export {
  enablePortsViewAtActivation,
  enablePortsViewWhenConnected,
  PORTS_VIEW_KEY,
  type PortsViewHost,
} from './resolver/ports-view.ts';
export {
  closeRemote,
  openLocal,
  type OpenOutcome,
  type OpenerHost,
  type OpenRequest,
  openRemote,
  reload,
} from './opener/opener.ts';
export {
  type ConnectInput,
  type ConnectPhase,
  type CancelSource,
  type Connector,
  type EditorResolver,
  type FailurePresenter,
  type ExecServerHandle,
  type PhaseName,
  type PresenterOutcome,
  type ProgressPort,
  type ProgressUpdate,
  type ProgressRequest,
  type Readiness,
  type Registration,
  registerResolver,
  type ResolvedConnection,
  type ResolverEditor,
  type ResolverHandle,
  type ResolverOptions,
} from './resolver/host.ts';
export {
  argvPath,
  type ArgvLocation,
  enabledProposedApiIds,
  isArgvFile,
} from './gate/argv.ts';
export {type DocumentEvents, savedAndClosed} from './gate/save-watch.ts';
export {
  type GateEditor,
  type GateIdentity,
  type SetupTexts,
  setupPortsOf,
} from './gate/setup-ports.ts';
export {gateEditorOf} from './gate/vscode-setup.ts';
export {
  familySetupPortsOf,
  type FamilySetupOptions,
} from './gate/family-setup.ts';
export {
  type RecentEntry,
  type RecentList,
  type RecentListEditor,
  recentListOf,
} from './recent/recent-list.ts';
export {phaseMessage} from './resolver/progress-message.ts';
export {
  barPositionOf,
  distroLink,
  WSL_RESOLVER_OPTIONS,
} from './resolver/wsl-options.ts';
export {
  resolverEditorOf,
  type ResolverEditorOptions,
} from './resolver/vscode-resolver.ts';
