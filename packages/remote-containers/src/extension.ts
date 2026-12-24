/**
 * @fileoverview The entry of Dev Containers in the desktop editor: it hands the editor to the activation, with the
 * proposed-API setup and the strings of the notices.
 */

import {appendFileSync, readFileSync, statSync, watch} from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes, randomUUID} from 'node:crypto';
import * as vscode from 'vscode';
import {
  decodeAuthority,
  encodeAuthority,
  familySetupPortsOf,
  type DecodedTarget,
  type LastResolve,
  openRemote,
  PORTS_VIEW_KEY,
  registerAuthorityLabel,
  resolverEditorOf,
} from 'lib-authority';
import {nodeLocalPort, nodePortProber} from 'lib-forwarding';
import {
  acquire,
  askpassEndpointPath,
  nodeClientEnvironment,
  nodeEndpointPort,
  nodeLauncherFiles,
  nodeTimer,
  runtimeFolder,
} from 'lib-helper';
import {programOnPath} from 'lib-host';
import {
  type CommandHandler,
  identifierHost,
  readSetting,
  type SettingEntry,
} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import {
  type OverrideValue,
  profileOf,
  serverDataFolderNameOrDefault,
} from 'lib-product';
import {
  createDistroInventory,
  createPathMapper,
  createWslRunner,
  installWslElevated,
  localFiles,
  localSession,
  localSpawner,
  windowsBuildFromRelease,
} from 'lib-wsl';
import {
  acceptanceStoreOf,
  downloadPortOf,
  type ExecServer,
  keptArchiveHashesOf,
  nodeClientFiles,
  nodeCredentialsPort,
} from 'lib-server';
import {standDownHost} from 'lib-standdown';
import {containersAcceptanceSink} from './acceptance-log.ts';
import {createActivationLog} from './logging/activation-log.ts';
import {
  openLastLogFile,
  openLogFile,
  type LogCommandPorts,
} from './logging/log-commands.ts';
import {discoverLogFiles} from './logging/log-files.ts';
import {createLogTerminal} from './logging/log-terminal.ts';
import {activateContainers} from './activation.ts';
import {
  cliBinFolderOf,
  launcherNameOf,
  refreshCliBin,
} from './cli-bin/cli-bin.ts';
import {
  type InstallDialog,
  installUserCliCommandOf,
} from './cli-bin/install-command.ts';
import {nodeCliBinFs} from './cli-bin/node-cli-bin-fs.ts';
import {
  nodeCandidatePorts,
  nodeLinkPorts,
  runPathProgram,
} from './cli-bin/node-install-fs.ts';
import {userPathOf} from './cli-bin/windows-path.ts';
import {
  type SerializedUri,
  serializedUriOf,
  windowOriginOf,
  windowPayloadOf,
} from './authority/payload.ts';
import {manifestStoreOf} from './features/manifest-store.ts';
import {downloadTextOver} from './authoring/catalogue-download.ts';
import {
  addConfiguration,
  savedWorkspaceOf,
  createDevContainerFile,
} from './authoring/create-file.ts';
import type {OptionRow} from './authoring/option-screens.ts';
import type {PickRow} from './authoring/template-pick.ts';
import type {WizardPorts} from './authoring/wizard-stages.ts';
import {
  slotOf,
  storeRootOf,
  type StoreFiles,
} from './authoring/user-data-store.ts';
import {gitRemotesOf, GIT_READ_MILLISECONDS} from './config/git-remotes.ts';
import {mirroredCandidatesOf} from './config/mirrored-lookup.ts';
import {openConfigurationFile} from './config/open-configuration-file.ts';
import {
  isWorkspaceWindow,
  openWorkspaceConfiguration,
} from './config/workspace-configuration.ts';
import {repositoryRootsOf} from './config/mirrored-paths.ts';
import {
  type ExternalConfiguration,
  externalConfigurationOf,
} from './volumes/external-configuration.ts';
import {storedCandidate, type StoredLookup} from './config/stored-candidate.ts';
import type {LocationRow} from './authoring/location.ts';
import {runWizard, wizardRunnerOf} from './authoring/wizard.ts';
import {
  type ConfigureFeaturesPorts,
  configureFeaturesOf,
  type WindowFolder,
} from './authoring/configure-features.ts';
import {addExtensionCommandOf} from './authoring/add-extension-command.ts';
import type {
  ConfigDocument,
  ConfigUri,
  ConfigurationEditPorts,
} from './config/configuration-edit.ts';
import {addFilesForFeatures} from './authoring/features-add-files.ts';
import {featuresRunOf} from './authoring/features-run.ts';
import {versionCheckOf} from './authoring/version-check.ts';
import {
  type AuthoringFiles,
  hostFiles,
  isUnder,
  routedFiles,
  windowFiles,
} from './authoring/window-files.ts';
import {finishTooltip} from './authoring/select-features.ts';
import {writeTemplate} from './authoring/write.ts';
import {configFilesOf, configSurfacesOf} from './config/config-ports.ts';
import type {ConfigFiles} from './config/discovery.ts';
import {type Candidate, discoverConfigurations} from './config/discovery.ts';
import {
  editorListing,
  type EditorFileSystem,
} from './config/editor-config-files.ts';
import {remoteLinesOfGitConfig} from './config/git-config-remotes.ts';
import {
  type DiagnosticsHost,
  featureDiagnosticsProviderOf,
} from './config/feature-diagnostics-provider.ts';
import {type CliBridge, cliBridgeOf} from './cli/cli-bridge.ts';
import {cliPathsOf} from './cli/cli-paths.ts';
import {nodeCliHost} from './cli/node-cli-host.ts';
import {systemCliPorts} from './cli/node-cli-ports.ts';
import {overrideStoreOf} from './cli/override-files.ts';
import {
  containerConnectorOf,
  noEngineProgramOf,
  type SshConnectDependencies,
  type WslConnectDependencies,
} from './connect/connector.ts';
import {bootstrapCliOf, NODE_CHECK_MILLISECONDS} from './cli/bootstrap-cli.ts';
import {
  packagedClientCli,
  placeCli,
  placeCliFiles,
  type PlaceRequest,
} from './cli/placed-cli.ts';
import {
  type SshConnectPorts,
  type SshHost,
  sshHostOf,
} from './connect/ssh-connect.ts';
import {openHostRelay} from './connect/host-relay.ts';
import {recentLabelPortsOf} from './connect/recent-editor.ts';
import {
  attachedContainerFamilyOf,
  appleContainerFamilyOf,
  k8sContainerFamilyOf,
  registerAttachedResolver,
  registerContainerResolver,
  RESOLVER_EDITOR_OPTIONS,
} from './connect/register-connector.ts';
import {
  runServerSteps,
  type ServerStepDependencies,
} from './connect/server-steps.ts';
import {wslConnectDependenciesOf} from './connect/wsl-connect.ts';
import {
  folderDialogOptions,
  workspaceDialogOptions,
} from './open/folder-dialog.ts';
import {openWorkspaceInContainer} from './open/open-workspace.ts';
import {canReopenInSSHOf, volumeOnSSHOf} from './open/reopen-in-ssh-key.ts';
import {canReopenLocallyOf} from './open/reopen-locally-key.ts';
import {reopenOriginHandlersOf} from './open/reopen-origin.ts';
import {
  type EngineSources,
  engineEnvironment,
  type PinnedEngine,
  pinnedEngineOf,
  withAmbientContext,
  withEnvironment,
} from './engine/effective-engine.ts';
import {configWatchOf} from './config-watch/config-watch.ts';
import {engineBaseOf, executableOf, fileOf} from './engine/executable.ts';
import {PODMAN_PROGRAM} from './engine/offer-podman.ts';
import {RANCHER_ENGINE_DOCUMENTATION} from './engine/offer-rancher.ts';
import {podmanPortsOf} from './engine/podman-machine-host.ts';
import {rancherPortsOf} from './engine/rancher-host.ts';
import {
  type FirstCheckHost,
  firstCheckHostOf,
  hostCheckDependencies,
} from './engine/first-check-host.ts';
import {programPlatformOf as programPlatformFor} from './engine/program-platform.ts';
import {distroReadingBridge} from './open/distro-read.ts';
import {windowsReportOf} from './engine/windows-report.ts';
import {heldCheckDependencies} from './engine/held-check.ts';
import type {EngineHost} from './engine/engine-host.ts';
import {wslEngineHost} from './engine/wsl-engine-host.ts';
import type {TargetsViewPorts} from './explorer/targets-view.ts';
import {desktopPortsOf} from './engine/desktop-host.ts';
import {askingEngine} from './engine/asking-engine.ts';
import {memoizedEndpoint} from './engine/endpoint-memo.ts';
import {nodeEngineHost} from './engine/node-engine-host.ts';
import {boxPointerOf, emptyPromptOf} from './engine/question-texts.ts';
import {createQuestionRouter} from './engine/ssh-questions.ts';
import {
  composeCheck,
  containerRequirements,
  currentContext,
  daemonFigures,
  dockerResolves,
  engineCheckStamper,
  firstCheck,
  firstCheckEnd,
  imageMissingReason,
  type PreflightDependencies,
} from './engine/preflight.ts';
import {
  type AskpassRelay,
  type AskpassRelayPorts,
  openAskpassRelay,
} from './volumes/askpass-relay.ts';
import {
  CLONE_TRUST_KEY,
  CLONE_TRUST_PAGE,
  type CloneCommandPorts,
  cloneFromLink,
  cloneSample,
  resolveConsented,
  cloneTrustAnswerOf,
  type CloneTrustPorts,
} from './volumes/clone-command.ts';
import {
  cloneInNamedVolume,
  cloneInRowVolume,
  type IntoVolumePorts,
} from './volumes/clone-named-volume.ts';
import {newDevContainer} from './volumes/new-dev-container.ts';
import {
  existingVolumes,
  fillTemplateVolume,
} from './volumes/template-volume.ts';
import {
  type NamedVolumeFact,
  namedVolumeInspectArguments,
  namedVolumeListArguments,
  namedVolumesOf,
  volumeInspectArguments,
} from './volumes/clone-volume.ts';
import {stepOf} from './volumes/engine-step.ts';
import {namedVolumeRowsOf} from './volumes/named-volume-pick.ts';
import {
  VOLUME_NAME_DEFAULT,
  volumeNameMessageOf,
} from './volumes/volume-name-rules.ts';
import {
  clearTypedSource,
  storeTypedSource,
  typedSourceRecorded,
} from './volumes/typed-source.ts';
import {
  clearTemplateVolume,
  storeTemplateVolume,
  templateVolumeRecorded,
} from './volumes/template-record.ts';
import {storeSampleSource, takeSampleSource} from './volumes/sample-source.ts';
import {bootstrapSettingsOf, recoveryImageTag} from './volumes/bootstrap.ts';
import {
  bootstrapFilesOf,
  bootstrapOverrideStoreOf,
  bootstrapPlace,
} from './volumes/bootstrap-files.ts';
import {
  type ContextSources,
  writeBuildContext,
} from './volumes/build-context.ts';
import {volumeRewriteOf} from './volumes/volume-rewrite.ts';
import {bootstrapAuthoringFiles} from './volumes/bootstrap-authoring-files.ts';
import {copiedExternal, hostFilesUnder} from './volumes/external-copy.ts';
import {configurationAdded} from './volumes/volume-configuration.ts';
import {containerCliHost} from './cli/container-cli-host.ts';
import {clientDisplayOf} from './relays/client-display.ts';
import {displayKindsOf} from './relays/display-kinds.ts';
import {displayText} from './relays/display-strings.ts';
import {harnessRelayKindsOf} from './relays/echo-relay.ts';
import {hostGitConfigOf} from './personalization/host-git-config.ts';
import {readHostKnownHosts} from './personalization/known-hosts-copy.ts';
import {agentRelayKind, hostAgentPath} from './relays/agent-relay.ts';
import {connectToDisplay} from './relays/net-host-end.ts';
import {sshRelayPartsOf} from './relays/ssh-gnupg.ts';
import {gpgRelayKind, type GpgRelayDependencies} from './relays/gpg-relay.ts';
import {
  hostAgentExtraSocket,
  type HostGnupgPorts,
  exportHostKeys,
  hostGnupg,
  hostKeyboxdSocket,
  launchHostKeyboxd,
  launchedHostAgent,
} from './relays/host-gpg.ts';
import {mountWaylandSocketOf, waylandMountOf} from './relays/wayland.ts';
import {credentialRelayKind} from './relays/credential-relay.ts';
import {answerDockerCredential} from './relays/docker-credential-relay.ts';
import {
  dockerHomeOf,
  readHostDockerConfiguration,
  hostDockerHelperFound,
  runHostDockerHelper,
} from './relays/host-docker-credential.ts';
import {runHostGitCredential} from './relays/host-git-credential.ts';
import {startRelayHost} from './relays/relay-host.ts';
import {ownText} from './surfaces/own-strings.ts';
import {modalArguments} from './surfaces/modal-arguments.ts';
import {cloneText} from './volumes/clone-strings.ts';
import {clonePullRequestInUniqueVolume} from './volumes/clone-pull-request.ts';
import {githubApiOf, githubCloneBaseOf} from './volumes/pull-request-lookup.ts';
import {passesLiveShape} from './volumes/pull-request-url.ts';
import {linkRequestOf} from './volumes/clone-link.ts';
import type {ClonePromptSurface} from './volumes/git-prompts.ts';
import {runHostProgram} from './volumes/host-program.ts';
import {precheck} from './volumes/precheck.ts';
import {sourceRowsOf} from './volumes/source-pick.ts';
import {githubOfferOf, pickGithubRepository} from './volumes/github-source.ts';
import {
  openRecoveryContainer,
  recoveryRetryUriOf,
} from './volumes/recovery-open.ts';
import {
  isRecoveryLog,
  leaveRecoveryLog,
  RECOVERY_LOG_HANDOFFS_KEY,
  takeRecoveryLog,
} from './volumes/recovery-log.ts';
import {recordRecoveryPick, recoveryPicked} from './volumes/recovery-record.ts';
import {
  recoveryConfigFileOf,
  recoveryWindowTargetOf,
} from './volumes/recovery-container.ts';
import {volumeTargetOf, windowOnVolume} from './volumes/volume-payload.ts';
import {
  type AttachPicker,
  type AttachPorts,
  type AttachWindow,
  attachToContainerRow,
  attachToRunningContainer,
  attachToViewletContainer,
} from './attach/attach-command.ts';
import {
  type AttachItem,
  type AttachRow,
  attachSourceOf,
} from './attach/containers.ts';
import {writeBackOf} from './attach/write-back.ts';
import {
  type ConfigPickItem,
  type HeldConfig,
  attachConfigCommandsOf,
} from './attach/config-commands.ts';
import {
  applicableConfigOf,
  attachConfigFilesOf,
} from './attach/config-files.ts';
import {nodeRunCopyPorts} from './attach/node-run-copy.ts';
import {withRunCopy} from './attach/run-copy.ts';
import {
  type AttachWarningPorts,
  attachWarningAccepted,
  attachWarningConfirmed,
} from './attach/warning.ts';
import {
  storedHistoryOf,
  updateStoredHistory,
  withFolderRemoved,
  recordableFoldersOf,
  withWindowFolders,
} from './attach/folder-history.ts';
import {
  ATTACH_PICK_HANDOFFS_KEY,
  isPickValue,
  leaveAttachPickLogged,
  takeAttachPick,
} from './attach/pick-handoff.ts';
import {attachPicked, recordAttachPick} from './attach/pick-record.ts';
import {
  k8sAttachCommandsOf,
  type K8sPickItem,
  type K8sPicker,
} from './attach/k8s-command.ts';
import {kubectlHostOf} from './engine/kubectl-host.ts';
import {k8sWindowOpenerOf, type K8sWindowPorts} from './attach/k8s-window.ts';
import {
  type ApplePickItem,
  appleAttachCommandOf,
} from './attach/apple-command.ts';
import {
  appleListingOf,
  appleEngineHostOf,
  appleProgramIn,
  isExecutableFile,
  appleSearchFolders,
} from './attach/apple-containers.ts';
import {appleWindowOpenerOf} from './attach/apple-window.ts';
import {idRecordOf} from './attach/id-record.ts';
import {wslRootOf} from './attach/payload.ts';
import type {Translate} from './surfaces/engine-dialogs.ts';
import {filled} from './surfaces/filled.ts';
import {composeRouteOf} from './engine/compose-route.ts';
import {
  effectiveEngineKey,
  endpointInEffect,
  endpointKeyOf,
} from './engine/engine-key.ts';
import {programSpawns} from './engine/program-spawns.ts';
import {dashHostOf} from './engine/ssh-endpoint.ts';
import {engineWatchOf} from './engine/engine-watch.ts';
import {
  commands,
  contextKeys,
  enabledApiProposals,
  settings,
  standDown,
  views,
} from './identifiers.generated.ts';
import {helpHandlersOf} from './help/help-commands.ts';
import {cacheVolumeOf} from './lifecycle/cache-volume.ts';
import {moveInstallIfLocal} from './extensions/install-if-local.ts';
import {POSIX_DELIMITER} from './compose/compose-file-list.ts';
import {composeResolverOf} from './compose/resolver.ts';
import {MOUNT_PERFORMANCE_PAGE} from './surfaces/recovery-presenter.ts';

import {containerLifecycleOf} from './lifecycle/container-lifecycle.ts';
import {createAttemptLog, writeAttemptLog} from './connect/attempt-log.ts';
import {
  isPendingEdit,
  openPendingEdit,
  PENDING_EDITS_KEY,
  storePendingEdit,
} from './open/pending-edit.ts';
import {
  defaultCacheFolderOf,
  NODE_CACHE_FOLDER_FILES,
} from './connect/client-cache-folder.ts';
import {nodeOwnFile} from './connect/own-file.ts';
import {isIntentValue, REBUILD_INTENTS_KEY} from './open/rebuild-intent.ts';
import {handoffKindOf} from './state/handoffs.ts';
import {rebuildContainer} from './open/rebuild.ts';
import {storePausedRetry} from './state/paused-retry.ts';
import {
  type NotificationRoot,
  type NotificationVariant,
  offerReopen,
  resetReopenNotification,
  workspaceKindOf,
} from './open/reopen-notification.ts';
import {markdownOfText} from './explorer/markdown-text.ts';
import {
  clearRecoveryNotice,
  resetRecoveryNotice,
} from './volumes/recovery-notice.ts';
import type {RecoveryWindowPorts} from './volumes/recovery-window.ts';
import {openFolderInContainer} from './open/open-folder.ts';
import {
  isNoRecentValue,
  NO_RECENT_ENTRIES_KEY,
  takeNoRecentEntry,
} from './open/no-recent-entry.ts';
import {
  inspectArguments,
  listedContainersOf,
} from './explorer/listed-containers.ts';
import {switchContainer} from './open/switch-container.ts';
import {
  SHUTDOWN_CLIENT_WAITS,
  shutdownHelperRequest,
} from './shutdown/helper-request.ts';
import {helperLogFileOf} from './shutdown/helper-log.ts';
import {handOverChosen} from './open/reload.ts';
import {createWindowLease} from './shutdown/window-lease.ts';
import {forwarderOf, type TunnelHost} from './ports/forwarder.ts';
import {holdsRequireLocalPort} from './ports/port-attributes.ts';
import {admitsWindow, type WindowManifest} from './open/command-window.ts';
import {HOST_TEMPLATES, reopenHandlersOf} from './open/reopen.ts';
import {distroRefusalOf, offeredKind} from './open/distro-refusal.ts';
import {withFailureShown} from './surfaces/failure-shown.ts';
import {distroRouteOf} from './open/distro-route.ts';
import type {
  DistroRouteOutcome,
  HostRouteOutcome,
  ReopenPorts,
  RoutedHost,
} from './open/reopen-ports.ts';
import {cloneCommandOf} from './volumes/clone-route.ts';
import {hostPrecheckPorts} from './volumes/host-precheck.ts';
import {
  type DetailsView,
  showDetailsWhenRegistered,
} from './explorer/details-view.ts';
import {mountPerformanceHintApplies} from './explorer/details-model.ts';
import {ensureExploreDefinition} from './volumes/explore-definition.ts';
import {
  viewletContainerIdOf,
  viewletVolumeNameOf,
} from './attach/viewlet-argument.ts';
import {INSPECT_TEMPLATES, inspectVolume} from './volumes/inspect-volume.ts';
import {installDocker, questionIn} from './engine/install-docker.ts';
import type {Argv, TerminalOutcome} from './wsl-install/platform-install.ts';
import {installDockerInWSL} from './wsl-install/command.ts';
import {
  type RebootGuardPorts,
  rebootOwed,
  rememberRebootAsked,
} from './wsl-install/reboot-guard.ts';
import {downloadInstaller} from './engine/installer-download.ts';
import {nodeDownloadHost, spawnInstaller} from './engine/node-installer.ts';
import {trySample} from './volumes/try-sample.ts';
import {exploreRowOf, plainVolumeNameOf} from './volumes/explore-row.ts';
import {
  engineListingOf,
  type EngineListing,
} from './explorer/engine-listing.ts';
import {
  type CleanUpCommands,
  cleanUpCommandsOf,
} from './explorer/clean-up-commands.ts';
import {containerLogOf} from './explorer/container-log.ts';
import {testConnectionOf} from './diagnostics/test-connection.ts';
import {inspectOf} from './explorer/inspect.ts';
import {
  containerRowOf,
  type RowActions,
  rowActionsOf,
} from './explorer/row-actions.ts';
import {
  type RecordedFolder,
  recordedFolderOf,
} from './explorer/targets-model.ts';
import {rowOpenOf} from './explorer/row-open.ts';
import {sharedContainerEvents} from './explorer/targets-events.ts';
import {confirmedIn} from './explorer/confirmation.ts';
import {removeVolumeOf} from './explorer/volume-actions.ts';
import type {TooltipLine} from './explorer/volumes-model.ts';
import {showVolumesWhenRegistered} from './explorer/volumes-view.ts';
import type {ShownView} from './explorer/when-registered.ts';
import {registeredNameOf} from './explorer/view-name.ts';
import {
  engineOfWindow,
  showTargetsWhenRegistered,
  type TargetsView,
  type TreeItemSpec,
} from './explorer/targets-view.ts';
import {licenceModalOf} from './surfaces/licence-modal.ts';
import {
  lifecyclePresenterOf,
  type StatusProgressPort,
  type TerminalPort,
} from './surfaces/lifecycle-terminal.ts';
import {recoveryPortsOf} from './surfaces/recovery-editor.ts';
import {reshownPickOf} from './surfaces/reshown-pick.ts';
import {ensureTrusted} from './trust/trust-gate.ts';
import {openOwnSettings} from './settings/settings-command.ts';

/** The warning of a window where the other Dev Containers extension runs, and its button. */
const STAND_DOWN_WARNING =
  'Dev Containers stays inactive in this window because another Dev Containers extension is enabled. Both use the same commands, settings and remote connections. Disable one of the two extensions and reload the window.';
const STAND_DOWN_BUTTON = 'Show Dev Containers Extension';

/** The English templates of the proposed-API setup notices; the placeholders are filled by the setup. */
const SETUP_TEXT_TEMPLATES = {
  setup:
    "{0} needs proposed VS Code APIs that {1} has not enabled for it. Add {2} to 'enable-proposed-api' in argv.json, then restart {1}.",
  failedAttempt:
    "The previous setup attempt did not enable the proposed APIs {0} needs. Check that 'enable-proposed-api' in argv.json lists 'remote-oss.remote-containers', then restart {1}.",
  restart: 'Quit and start {1} again to apply the changes to argv.json.',
  configureButton: 'Configure Runtime Arguments',
  notNowButton: 'Not Now',
  quitButton: 'Quit {1}',
};

/** What the editor tells about the extension, as far as activation reads it. */
interface Manifest extends WindowManifest {
  displayName: string;
  version: string;
  contributes?: WindowManifest['contributes'] & {
    commands?: Array<{command: string; title: string}>;
  };
}

/** The folders the window has open, by scheme, path on this machine and path in the folder's own file system. */
function windowFolders(): Array<{
  scheme: string;
  fsPath: string;
  authority: string;
  path: string;
}> {
  return (vscode.workspace.workspaceFolders ?? []).map(folder => ({
    scheme: folder.uri.scheme,
    fsPath: folder.uri.fsPath,
    authority: folder.uri.authority,
    path: folder.uri.path,
  }));
}

/**
 * The path in the container of the only folder of a dev container window; none in any other window. Read at each call,
 * because the window's folders can change.
 */
function containerFolder(): string | undefined {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const [only] = folders;
  return folders.length === 1 &&
    only?.uri.scheme === 'vscode-remote' &&
    vscode.env.remoteName === 'dev-container'
    ? only.uri.path
    : undefined;
}

/** The address of a path the authoring command uses: in the container for a path of the window's folder, else here. */
function authoringUriOf(file: string): vscode.Uri {
  const root = containerFolder();
  const [folder] = vscode.workspace.workspaceFolders ?? [];
  return root !== undefined && folder !== undefined && isUnder(root, file)
    ? folder.uri.with({path: file})
    : vscode.Uri.file(file);
}

/** The wizard's ports with no choice of where the files go: for a window whose files can only go to its own host. */
function withoutLocation(ports: WizardPorts): WizardPorts {
  const copy = {...ports};
  delete copy.location;
  return copy;
}

function translate(template: string): string {
  return vscode.l10n.t(template);
}

/** The document-edit seam over the editor: its open documents, its edits and saves, and its file system. */
function configurationEditPortsOf(): ConfigurationEditPorts {
  const files = vscode.workspace.fs;
  function uriOf(uri: ConfigUri): vscode.Uri {
    return uri as vscode.Uri;
  }
  function documentOf(document: ConfigDocument): vscode.TextDocument {
    return document as vscode.TextDocument;
  }
  return {
    openDocuments: () => vscode.workspace.textDocuments,
    openTextDocument: uri =>
      Promise.resolve(vscode.workspace.openTextDocument(uriOf(uri))),
    applyEdit: (document, text) => {
      const target = documentOf(document);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        target.uri,
        new vscode.Range(
          target.positionAt(0),
          target.positionAt(target.getText().length),
        ),
        text,
      );
      return Promise.resolve(vscode.workspace.applyEdit(edit));
    },
    save: document => Promise.resolve(documentOf(document).save()),
    fileSystem: {
      stat: async uri => ({
        symbolicLink:
          ((await files.stat(uriOf(uri))).type &
            vscode.FileType.SymbolicLink) !==
          0,
      }),
      readFile: async uri =>
        new TextDecoder().decode(await files.readFile(uriOf(uri))),
      writeFile: (uri, text) =>
        Promise.resolve(
          files.writeFile(uriOf(uri), new TextEncoder().encode(text)),
        ),
      // The editor's own overwrite deletes the target before it renames, so a file is missing in between: a file of
      // the disk is renamed over its target in one step.
      rename: async (from, target) => {
        const source = uriOf(from);
        const destination = uriOf(target);
        if (source.scheme === 'file' && destination.scheme === 'file') {
          await rename(source.fsPath, destination.fsPath);
          return;
        }
        await files.rename(source, destination, {overwrite: true});
      },
      delete: uri => Promise.resolve(files.delete(uriOf(uri))),
    },
    realPath: uri => realpath(uri.fsPath),
    workspaceFolders: () =>
      (vscode.workspace.workspaceFolders ?? []).map(each => each.uri),
    fileUri: fsPath => vscode.Uri.file(fsPath),
    sibling: (uri, name) =>
      vscode.Uri.joinPath(vscode.Uri.joinPath(uriOf(uri), '..'), name),
    unique: randomUUID,
  };
}

/** The id of the extension a row of the Extensions view hands the command: its `identifier.id`; none for anything else. */
function extensionIdOf(extension: unknown): string | undefined {
  const identifier =
    typeof extension === 'object' && extension !== null
      ? (extension as Record<string, unknown>).identifier
      : undefined;
  const written =
    typeof identifier === 'object' && identifier !== null
      ? (identifier as Record<string, unknown>).id
      : undefined;
  return typeof written === 'string' && written !== '' ? written : undefined;
}

/** The buttons of a modal as items whose first one closes it, so that the editor adds no Cancel of its own. */
function closingFirst(buttons: readonly string[]): vscode.MessageItem[] {
  return buttons.map((title, index) => ({
    title,
    isCloseAffordance: index === 0,
  }));
}

/** The ports every attach family's window opener shares: the label, the recorded pick and the new window. */
function newWindowPorts(
  context: vscode.ExtensionContext,
  recordPick: (key: string) => Promise<void>,
): Pick<K8sWindowPorts, 'openWindow' | 'recordPick' | 'registerLabel'> {
  return {
    registerLabel: (decoded, suffix) => {
      context.subscriptions.push(
        registerAuthorityLabel(vscode.workspace, decoded, suffix),
      );
    },
    recordPick,
    openWindow: authority =>
      openRemote(
        {
          executeCommand: (command, ...parameters) =>
            vscode.commands.executeCommand(command, ...parameters),
          addressOf: parts => vscode.Uri.from(parts),
        },
        authority,
        {pathKind: 'folder', target: 'new'},
      ),
  };
}

/** What the attach warning needs of the editor, over the profile whose global state is `memento`. */
function attachWarningPortsOf(memento: vscode.Memento): AttachWarningPorts {
  return {
    global: memento,
    show: (message, detail, buttons) =>
      vscode.window.showWarningMessage(
        ...modalArguments(message, detail),
        ...buttons,
      ),
    openExternal: address => vscode.env.openExternal(vscode.Uri.parse(address)),
    translate,
  };
}

/** Asks the attach warning of the profile whose global state is `memento`; whether the attach may go on. */
function attachWarningAsked(memento: vscode.Memento): Promise<boolean> {
  return attachWarningAccepted(attachWarningPortsOf(memento));
}

/** A modal dialog with the buttons, the first the primary one and Cancel the close affordance; gives the title chosen. */
async function modalShown(
  severity: 'error' | 'info',
  message: string,
  detail: string,
  buttons: readonly string[],
): Promise<string | undefined> {
  const cancel = translate('Cancel');
  const items = buttons.map(title => ({
    title,
    isCloseAffordance: title === cancel,
  }));
  const chosen =
    severity === 'error'
      ? await vscode.window.showErrorMessage(
          ...modalArguments(message, detail),
          ...items,
        )
      : await vscode.window.showInformationMessage(
          ...modalArguments(message, detail),
          ...items,
        );
  return chosen?.title;
}

/** One dialog of the install command: the primary button first and the one that closes it, Cancel or the only one. */
async function installDialogShown(
  dialog: InstallDialog,
): Promise<string | undefined> {
  const cancel = translate('Cancel');
  const closing = dialog.buttons.includes(cancel) ? cancel : dialog.buttons[0];
  const items = [
    dialog.primary,
    ...dialog.buttons.filter(title => title !== dialog.primary),
  ].map(title => ({title, isCloseAffordance: title === closing}));
  return (
    await vscode.window.showInformationMessage(
      ...modalArguments(
        dialog.message,
        dialog.detail === '' ? undefined : dialog.detail,
      ),
      ...items,
    )
  )?.title;
}

/** What the editor asks of a tree whose nodes are `Node`. */
interface TreeProvider<Node> {
  onDidChangeTreeData(listener: () => void): {dispose(): void};
  getChildren(node: Node | undefined): Promise<readonly Node[]>;
  getTreeItem(node: Node): TreeItemSpec;
}

/**
 * The tree view of the editor for `provider`, with each node's item made from what the provider says of it. Its title
 * is set through a cast, since exact optional types do not let a plain assignment clear it; giving none leaves the
 * header blank, so none brings back the name the manifest gives the view.
 */
function treeViewOf<Node>(
  viewId: string,
  provider: TreeProvider<Node>,
  extensionUri: vscode.Uri,
) {
  const emitter = new vscode.EventEmitter<undefined>();
  const subscription = provider.onDidChangeTreeData(() => {
    emitter.fire(undefined);
  });
  /** The text of the strings file `file` of the extension, or none when it can't be read. */
  function readStrings(file: string): string | undefined {
    try {
      return readFileSync(path.join(extensionUri.fsPath, file), 'utf8');
    } catch {
      return undefined;
    }
  }
  const treeView = vscode.window.createTreeView<Node>(viewId, {
    treeDataProvider: {
      onDidChangeTreeData: emitter.event,
      getChildren: async node => [...(await provider.getChildren(node))],
      getTreeItem: node => treeItemOf(provider.getTreeItem(node), extensionUri),
    },
    showCollapseAll: false,
  });
  return {
    onDidChangeVisibility: (listener: (visible: boolean) => void) =>
      treeView.onDidChangeVisibility(event => {
        listener(event.visible);
      }),
    setTitle: (title: string | undefined) => {
      (treeView as {title: string | undefined}).title =
        title ?? registeredNameOf(readStrings, vscode.env.language, viewId);
    },
    dispose: () => {
      treeView.dispose();
      subscription.dispose();
      emitter.dispose();
    },
  };
}

/**
 * The hover of a row: one paragraph for each line, its icon first. Every text goes in as text and so shows as it is
 * written, never as markup; only the address of a link is markup, and the model builds it.
 */
function tooltipOf(lines: readonly TooltipLine[]): vscode.MarkdownString {
  const tooltip = new vscode.MarkdownString(undefined, true);
  tooltip.isTrusted = false;
  tooltip.supportHtml = false;
  lines.forEach((line, index) => {
    if (index > 0) {
      tooltip.appendMarkdown('\n\n');
    }
    tooltip.appendMarkdown(`$(${line.icon}) `);
    if (line.link === undefined) {
      tooltip.appendText(line.text);
    } else {
      tooltip.appendMarkdown('[').appendText(line.text);
      tooltip.appendMarkdown(`](${line.link})`);
    }
  });
  return tooltip;
}

/** The editor's tree item for what the view says of a node; the package's own icons are in its `resources`. */
function treeItemOf(
  spec: TreeItemSpec,
  extensionUri: vscode.Uri,
): vscode.TreeItem {
  const item = new vscode.TreeItem(
    spec.label,
    spec.expanded
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.None,
  );
  item.id = spec.id;
  if (spec.description !== undefined) {
    item.description = spec.description;
  }
  if (typeof spec.tooltip === 'string') {
    item.tooltip =
      spec.tooltipAsText === true
        ? new vscode.MarkdownString(markdownOfText(spec.tooltip))
        : spec.tooltip;
  } else if (spec.tooltip !== undefined) {
    item.tooltip = tooltipOf(spec.tooltip);
  }
  if (spec.contextValue !== undefined) {
    item.contextValue = spec.contextValue;
  }
  if (spec.icon?.kind === 'theme') {
    item.iconPath = new vscode.ThemeIcon(spec.icon.id);
  } else if (spec.icon !== undefined) {
    const file = spec.icon.file;
    item.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'resources', 'light', file),
      dark: vscode.Uri.joinPath(extensionUri, 'resources', 'dark', file),
    };
  }
  return item;
}

/** The editor's terminals as the lifecycle presenter uses them: a pseudoterminal that is transient and takes focus. */
function terminalPortOf(): TerminalPort {
  return {
    open: (name, onInput, onClosed, onDimensions) => {
      const written = new vscode.EventEmitter<string>();
      const early: string[] = [];
      let ready = false;
      const terminal = vscode.window.createTerminal({
        name,
        isTransient: true,
        // eslint-disable-next-line id-length -- the editor's name for the option
        pty: {
          onDidWrite: written.event,
          open: (initialDimensions: vscode.TerminalDimensions | undefined) => {
            if (initialDimensions !== undefined) {
              onDimensions({
                rows: initialDimensions.rows,
                columns: initialDimensions.columns,
              });
            }
            ready = true;
            for (const text of early.splice(0)) {
              written.fire(text);
            }
          },
          close: onClosed,
          handleInput: onInput,
          setDimensions: (dimensions: vscode.TerminalDimensions) => {
            onDimensions({rows: dimensions.rows, columns: dimensions.columns});
          },
        },
      });
      terminal.show(false);
      return {
        write: text => {
          if (ready) {
            written.fire(text);
          } else {
            early.push(text);
          }
        },
        close: () => {
          terminal.dispose();
        },
      };
    },
  };
}

/** The editor's window progress (its status bar entry) as the lifecycle presenter uses it. */
function statusProgressPortOf(): StatusProgressPort {
  return {
    show: title => {
      const ender: {finish?: () => void} = {};
      const finished = new Promise<void>(resolve => {
        ender.finish = resolve;
      });
      void vscode.window.withProgress(
        {location: vscode.ProgressLocation.Window, title},
        () => finished,
      );
      return () => {
        ender.finish?.();
      };
    },
  };
}

/** The places of a window's folders where dev container configurations are: the dotfile and the `.devcontainer` folder. */
const CONFIGURATION_PATTERN =
  '{.devcontainer.json,.devcontainer/**/devcontainer.json}';

/** The editor behind the diagnostics of the Feature ids. */
function featureDiagnosticsHost(): DiagnosticsHost {
  const collection = vscode.languages.createDiagnosticCollection(
    'dev-containers-features',
  );
  return {
    folders: () =>
      (vscode.workspace.workspaceFolders ?? []).map(each => each.uri.fsPath),
    onFoldersChanged: listener =>
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        listener();
      }),
    findConfigurations: async folder =>
      (
        await vscode.workspace.findFiles(
          new vscode.RelativePattern(folder, CONFIGURATION_PATTERN),
          null,
        )
      ).map(each => each.fsPath),
    readFromDisk: async file => {
      try {
        return new TextDecoder().decode(
          await vscode.workspace.fs.readFile(vscode.Uri.file(file)),
        );
      } catch {
        return undefined;
      }
    },
    openText: file =>
      vscode.workspace.textDocuments
        .find(each => each.uri.fsPath === file)
        ?.getText(),
    watch: (folder, listener) => {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, CONFIGURATION_PATTERN),
      );
      const subscriptions = [
        watcher.onDidCreate(each => {
          listener(each.fsPath);
        }),
        watcher.onDidChange(each => {
          listener(each.fsPath);
        }),
        watcher.onDidDelete(each => {
          listener(each.fsPath);
        }),
      ];
      return {
        dispose: () => {
          for (const subscription of subscriptions) {
            subscription.dispose();
          }
          watcher.dispose();
        },
      };
    },
    onTextChanged: listener =>
      vscode.workspace.onDidChangeTextDocument(event => {
        listener(event.document.uri.fsPath);
      }),
    setDiagnostics: (file, diagnostics) => {
      collection.set(
        vscode.Uri.file(file),
        diagnostics.map(each => {
          const shown = new vscode.Diagnostic(
            new vscode.Range(
              each.range.start.line,
              each.range.start.character,
              each.range.end.line,
              each.range.end.character,
            ),
            each.message,
            vscode.DiagnosticSeverity.Error,
          );
          shown.code = {
            value: each.code.value,
            target: vscode.Uri.parse(each.code.target),
          };
          return shown;
        }),
      );
    },
    deleteDiagnostics: file => {
      collection.delete(vscode.Uri.file(file));
    },
    dispose: () => {
      collection.dispose();
    },
  };
}

/** The text of the file `file` of the host, `undefined` when it is not there. */
async function readHostFile(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** The external configuration the current `repositoryConfigurationPaths` give for the clone of `url`. */
function externalConfigurationFor(
  url: string,
): Promise<ExternalConfiguration | undefined> {
  return externalConfigurationOf(
    repositoryRootsOf(effectiveSetting(settings.repositoryConfigurationPaths)),
    url,
    readHostFile,
  );
}

/** The effective value of `entry`, read from the editor as it is now: the winning side of its pair, else the default. */
function effectiveSetting(entry: SettingEntry): unknown {
  return readSetting(
    {
      inspectSetting: settingId =>
        vscode.workspace.getConfiguration().inspect(settingId) ?? {},
    },
    entry,
  );
}

/** Where this machine starts a process: its platform and its temporary folder. */
function spawnPlacement(): {platform: NodeJS.Platform; temporary: string} {
  return {platform: process.platform, temporary: os.tmpdir()};
}

/** The home folder of the host's Docker configuration: the user's profile on Windows, else the home of the editor's user. */
function dockerHome(): string {
  return dockerHomeOf(process.platform, {
    environment: () => os.homedir(),
    profile: () => os.userInfo().homedir,
  });
}

/** The value `entry` holds in the user's settings, as its pair says; none when unset, never a declared default. */
function userSetting(entry: SettingEntry): unknown {
  return readSetting(
    {
      inspectSetting: settingId => ({
        globalValue: vscode.workspace.getConfiguration().inspect(settingId)
          ?.globalValue,
      }),
    },
    entry,
  );
}

/** What the host's GnuPG reading needs of this machine: the user's home folder and the editor's own environment. */
function hostGnupgPorts(): HostGnupgPorts {
  return {host: {home: os.homedir(), environment: process.env}};
}

/** What a relay to one of this machine's GnuPG sockets needs of it; the socket's path and the user's notice are the kind's. */
function gnupgRelayDependencies(
  logger: Logger,
  hostSocketPath: GpgRelayDependencies['hostSocketPath'],
  unreachable: GpgRelayDependencies['unreachable'],
): GpgRelayDependencies {
  return {
    logger,
    platform: process.platform,
    processId: process.pid,
    hostSocketPath,
    readSocketFile: file => readFile(file),
    connectUnix: (file, cancellation) =>
      connectToDisplay({kind: 'unix', path: file}, cancellation),
    connectTcp: (port, cancellation) =>
      connectToDisplay({kind: 'tcp', host: '127.0.0.1', port}, cancellation),
    unreachable,
  };
}

/** The sources of the effective engine, read from the editor as they are now. */
function engineSources(): EngineSources {
  const configuration = vscode.workspace.getConfiguration();
  return {
    containersEnvironment: configuration.get('containers.environment'),
    dockerEnvironment: configuration.get('docker.environment'),
    dockerHost: configuration.get('docker.host'),
    certPath: configuration.get('docker.certPath'),
    tlsVerify: configuration.get('docker.tlsVerify'),
    processEnvironment: process.env,
  };
}

/** The key of the global state that keeps the boot a reboot was asked for in. */
const REBOOT_ASKED_KEY = 'remote-containers.installDockerInWSL.rebootAsked';

/** The title of the notification of Install Docker in WSL: the command's own name, which the step follows. */
const INSTALL_NOTIFICATION_TITLE = 'Installing Docker in WSL';

/** Runs `argv` in a terminal of the editor, and resolves when that terminal closes; a cancellation closes it. */
function runInTerminal(
  argv: Argv,
  cancellation: AbortSignal,
): Promise<TerminalOutcome> {
  const [shellPath, ...shellArgs] = argv;
  const terminal = vscode.window.createTerminal({
    name: translate(INSTALL_NOTIFICATION_TITLE),
    shellPath,
    shellArgs,
  });
  terminal.show();
  return new Promise(resolve => {
    const closed = vscode.window.onDidCloseTerminal(each => {
      if (each === terminal) {
        closed.dispose();
        resolve({kind: 'exited', status: terminal.exitStatus?.code});
      }
    });
    cancellation.addEventListener(
      'abort',
      () => {
        closed.dispose();
        terminal.dispose();
        resolve({kind: 'cancelled'});
      },
      {once: true},
    );
  });
}

/** What Install Docker in WSL reads: `wsl.exe` through this Windows' own runner, and the build of this Windows. */
function wslReadsOf() {
  const runner = createWslRunner({
    spawner: localSpawner,
    files: localFiles,
    session: localSession(process.env),
  });
  const windowsBuild = windowsBuildFromRelease(os.release());
  return {
    runner,
    inventory: createDistroInventory({runner, windowsBuild}),
    windowsBuild,
    environment: process.env,
    translate,
  };
}

/** What the window's engine is made from: the Docker program the settings name, the folders and their trust. */
function windowEnginePortsOf(preflight: {
  engineFor(file: string): EngineHost;
}): Pick<
  TargetsViewPorts,
  'dockerPath' | 'folders' | 'engineFor' | 'trusted' | 'platform'
> {
  return {
    platform: process.platform,
    dockerPath: () => effectiveSetting(settings.dockerPath),
    trusted: () => vscode.workspace.isTrusted,
    folders: () =>
      (vscode.workspace.workspaceFolders ?? []).map(
        folder => folder.uri.fsPath,
      ),
    engineFor: file => preflight.engineFor(file),
  };
}

/** A quick pick that is empty and busy until it is filled, filtering on the label alone. */
function quickPickerOf<Item extends vscode.QuickPickItem>(
  placeholder: string,
): {
  fill: (items: readonly Item[]) => void;
  chosen: Promise<Item | undefined>;
  isOpen: () => boolean;
  reveal: () => void;
  close: () => void;
} {
  const picker = vscode.window.createQuickPick<Item>();
  picker.placeholder = placeholder;
  picker.matchOnDescription = false;
  picker.busy = true;
  const state = {open: true};
  const chosen = new Promise<Item | undefined>(resolve => {
    picker.onDidAccept(() => {
      resolve(picker.selectedItems[0]);
      picker.hide();
    });
    picker.onDidHide(() => {
      state.open = false;
      resolve(undefined);
      picker.dispose();
    });
  });
  picker.show();
  return {
    isOpen: () => state.open,
    fill: items => {
      picker.items = [...items];
      picker.busy = false;
    },
    chosen,
    reveal: () => {
      picker.show();
    },
    close: () => {
      picker.hide();
    },
  };
}

/** The picker over the running containers, while it is open: no title. */
function attachPickerOf(translate: Translate): AttachPicker {
  return quickPickerOf<AttachItem>(
    translate('Select the container to attach VS Code'),
  );
}

/** The picker over the pods or the containers of a pod, while it is open. */
function k8sPickerOf<Value>(placeholder: string): K8sPicker<Value> {
  const picker = quickPickerOf<K8sPickItem<Value>>(placeholder);
  return {
    ...picker,
    chosen: picker.chosen.then(item => item?.value),
  };
}

/** Called by the editor when the extension activates. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  /** The time source of the activation's log: its start, and the time of each of its lines. */
  const clock = Date.now;
  const activationStart = clock();
  const manifest = context.extension.packageJSON as Manifest;
  const profile = profileOf(
    await readFile(path.join(vscode.env.appRoot, 'product.json'), 'utf8'),
  );
  /** The lines of the connect attempt that is running or has failed, which a failure dialog writes to a file. */
  const attemptLog = createAttemptLog();
  /** What the window's connection says of its target, for the commands that edit its configuration; the connector gives it once it exists. */
  const windowTarget: {
    attached: () =>
      {image: string; name: string; folder: string | undefined} | undefined;
    ownConfigFile: () => string | undefined;
    held: () => HeldConfig | undefined;
  } = {
    attached: () => undefined,
    ownConfigFile: () => undefined,
    held: () => undefined,
  };
  /** How this window's last settled resolve ended; the resolver gives it once it is registered. */
  const resolved: {lastResolve: () => LastResolve} = {
    lastResolve: () => 'none',
  };
  /** Tells the shutdown helper that this window leaves its container; the connector gives it once it exists. */
  const windowShutdown: {
    leave(): Promise<void>;
    handOver(payload: string): Promise<void>;
    releaseHandOver(): Promise<void>;
  } = {
    leave: () => Promise.resolve(),
    handOver: () => Promise.resolve(),
    releaseHandOver: () => Promise.resolve(),
  };
  const activationLog = createActivationLog(
    context.logUri.fsPath,
    activationStart,
  );
  const logTerminal = createLogTerminal(
    {createTerminal: options => vscode.window.createTerminal(options)},
    activationLog,
  );
  const logCommandPorts: LogCommandPorts = {
    currentFile: activationLog.file,
    files: () => discoverLogFiles(context.logUri.fsPath),
    pick: async (placeholder, rows) => {
      const picked = await vscode.window.showQuickPick(
        rows.map(entry => ({
          label: entry.label,
          description: entry.description,
          source: entry,
        })),
        {placeHolder: placeholder},
      );
      return picked?.source;
    },
    open: async file => {
      await vscode.window.showTextDocument(vscode.Uri.file(file), {
        preview: true,
      });
    },
    showInformation: async (detail, button) => {
      await vscode.window.showInformationMessage(
        ...modalArguments('', detail),
        {
          title: button,
          isCloseAffordance: true,
        },
      );
    },
    translate,
  };
  const configFiles = configFilesOf(
    {
      readDirectory: folder =>
        vscode.workspace.fs.readDirectory(vscode.Uri.file(folder)),
      readFile: file => vscode.workspace.fs.readFile(vscode.Uri.file(file)),
      stat: path => vscode.workspace.fs.stat(vscode.Uri.file(path)),
    },
    vscode.FileType,
  );
  const collate = new Intl.Collator(undefined, {sensitivity: 'accent'}).compare;
  /** What a window leaves for the one that follows its reload: files of the extension's own storage, taken once. */
  const rebuildHandoffs = {
    ...handoffKindOf({
      storageFolder: context.globalStorageUri.fsPath,
      name: 'rebuild-intent',
      earlier: context.globalState,
      earlierKey: REBUILD_INTENTS_KEY,
      isValue: isIntentValue,
      now: Date.now,
    }),
    hostId: randomUUID(),
  };
  const noRecentHandoffs = {
    ...handoffKindOf({
      storageFolder: context.globalStorageUri.fsPath,
      name: 'no-recent-entry',
      earlier: context.globalState,
      earlierKey: NO_RECENT_ENTRIES_KEY,
      isValue: isNoRecentValue,
      now: Date.now,
    }),
    hostId: rebuildHandoffs.hostId,
  };
  const attachPickHandoffs = handoffKindOf({
    storageFolder: context.globalStorageUri.fsPath,
    name: 'attach-pick',
    earlier: context.globalState,
    earlierKey: ATTACH_PICK_HANDOFFS_KEY,
    isValue: isPickValue,
    now: Date.now,
  });
  /** Whether the target was picked: in the profile, or by a window that left the pick for this one. */
  function pickedOrHandedOver(key: string): boolean {
    if (attachPicked(context.globalState, key)) {
      return true;
    }
    if (!takeAttachPick(attachPickHandoffs, key)) {
      return false;
    }
    // The connector asks the profile again after the resolver's gate, and a handoff is taken only once.
    recordAttachPick(context.globalState, key).catch(() => undefined);
    return true;
  }
  const pendingEditHandoffs = handoffKindOf({
    storageFolder: context.globalStorageUri.fsPath,
    name: 'pending-edit',
    earlier: context.globalState,
    earlierKey: PENDING_EDITS_KEY,
    isValue: isPendingEdit,
    now: Date.now,
  });
  const recoveryLogHandoffs = handoffKindOf({
    storageFolder: context.globalStorageUri.fsPath,
    name: 'recovery-log',
    earlier: context.globalState,
    earlierKey: RECOVERY_LOG_HANDOFFS_KEY,
    isValue: isRecoveryLog,
    now: Date.now,
  });
  /** Opens the failed attempt's log `file`, a file of this machine, in a second, unfocused group beside the configuration. */
  function openLogBeside(file: string): PromiseLike<unknown> {
    return vscode.window.showTextDocument(vscode.Uri.file(file), {
      preview: true,
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    });
  }
  /** Whether the file `file` of this machine exists. */
  function localFileExists(file: string): Promise<boolean> {
    return Promise.resolve(
      vscode.workspace.fs.stat(vscode.Uri.file(file)),
    ).then(
      () => true,
      () => false,
    );
  }
  /** The extension's store of configurations outside the workspace, which the open commands and the wizard look in. */
  const userDataStore: StoreFiles = {
    folderNames: async folder =>
      (await readdir(folder, {withFileTypes: true}).catch(() => []))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name),
    readText: file => readFile(file, 'utf8').catch(() => undefined),
  };
  const storedLookup: StoredLookup = {
    root: storeRootOf(context.globalStorageUri.fsPath),
    store: userDataStore,
    home: os.homedir(),
  };
  /** The configurations the remotes of `folder` map to under the roots of the setting; none while it is untrusted. */
  function mirroredFor(
    logger: Logger,
    remotesOf: (
      directory: string,
    ) => Promise<string | undefined> = directory => {
      const gitProgram = programOnPath('git', process.env);
      return gitProgram === undefined
        ? Promise.resolve(undefined)
        : gitRemotesOf(
            nodeEngineHost(gitProgram),
            directory,
            AbortSignal.timeout(GIT_READ_MILLISECONDS),
          );
    },
  ): (folder: string) => Promise<Candidate[]> {
    return folder =>
      mirroredCandidatesOf(
        {
          trusted: () => vscode.workspace.isTrusted,
          roots: () =>
            repositoryRootsOf(
              effectiveSetting(settings.repositoryConfigurationPaths),
            ),
          remotes: remotesOf,
          list: target => configFiles.list(target),
          compare: collate,
          home: os.homedir(),
          logger,
        },
        folder,
      );
  }
  let targetsView: TargetsView | undefined;
  let volumesView: ShownView | undefined;
  let removeVolume: ((argument: unknown) => Promise<void>) | undefined;
  let detailsView: DetailsView | undefined;
  let rowActions: RowActions | undefined;
  let cleanUp: CleanUpCommands | undefined;
  let volumeListing: EngineListing | undefined;
  /** The volume listing over the engine a program names, for the engine of an SSH host. */
  let volumeListingOver:
    ((engineFor: (program: string) => EngineHost) => EngineListing) | undefined;
  /** The SSH side of the connector, made when the extension has served; a window reached through SSH routes its commands over it. */
  let sshHosts: SshConnectDependencies | undefined;
  let wslHosts: WslConnectDependencies | undefined;
  /** The platform the Docker program of the folder `base` runs on: Linux when the engine is in a WSL distro. */
  function programPlatformOf(base: string | undefined): string {
    const hosts = wslHosts;
    return programPlatformFor(
      base,
      vscode.env.remoteName,
      hosts === undefined ? undefined : () => hosts.settings(),
      process.platform,
    );
  }
  let testConnection: (() => Promise<void>) | undefined;
  /** The engine the Dev Volumes view lists with, once the window's engine is known. */
  let volumeEngine: (() => EngineHost | undefined) | undefined;
  let inspectRow: ((argument: unknown) => Promise<void>) | undefined;
  let showContainerLog: ((argument: unknown) => Promise<void>) | undefined;
  /** The files of the installed extension that the build context of the bootstrap image is made of. */
  function contextSources(): ContextSources {
    const cliFiles = cliPathsOf(context.extensionPath, vscode.env.appRoot);
    return {
      dockerfile: path.join(
        context.extensionPath,
        'resources',
        'volume-bootstrap',
        'Dockerfile',
      ),
      cliFolder: path.dirname(cliFiles.entry),
      preload: cliFiles.preload,
    };
  }
  function bridgeFor(
    environment: Readonly<Record<string, string | undefined>>,
    logger: Logger,
    volume?: {
      configText: string;
      rewrite: (configText: string) => string | undefined;
    },
  ): CliBridge {
    return cliBridgeOf(
      nodeCliHost(
        {
          ...cliPathsOf(context.extensionPath, vscode.env.appRoot),
          node: process.execPath,
          compileCache: path.join(
            context.globalStorageUri.fsPath,
            'cli-compile-cache',
          ),
        },
        environment,
        systemCliPorts,
      ),
      volume === undefined
        ? {readText: file => readFile(file, 'utf8')}
        : {readText: () => Promise.resolve(volume.configText)},
      overrideStoreOf(context.globalStorageUri.fsPath),
      environment,
      logger,
      volume?.rewrite,
      volume === undefined ? path.delimiter : undefined,
    );
  }
  /** The clone's trust confirmation over the editor: the profile's record, its modal, and our page about it. */
  function cloneTrustPorts(): CloneTrustPorts {
    return {
      accepted: () => context.globalState.get(CLONE_TRUST_KEY) === true,
      confirm: () =>
        cloneTrustAnswerOf({
          show: (message, detail, buttons) =>
            vscode.window.showWarningMessage(
              ...modalArguments(message, detail),
              ...buttons,
            ),
          translate,
        }),
      remember: async () => {
        await context.globalState.update(CLONE_TRUST_KEY, true);
      },
      learnMore: () => {
        void vscode.env.openExternal(vscode.Uri.parse(CLONE_TRUST_PAGE));
      },
      takeSample: url => takeSampleSource(context.globalState, url, Date.now()),
    };
  }
  /** The wizard's ports over `authoringFiles`, with its log lines to `logger`. */
  function wizardPortsOf(
    logger: Logger,
    authoringFiles: AuthoringFiles,
  ): WizardPorts {
    const bridge = bridgeFor(process.env, logger);
    return {
      catalogue: {
        environment: process.env,
        download: downloadTextOver((address, init) => fetch(address, init)),
        setTimer: (milliseconds, callback) => {
          const timer = setTimeout(callback, milliseconds);
          return () => {
            clearTimeout(timer);
          };
        },
      },
      dialogs: {
        showModalError: message =>
          vscode.window.showErrorMessage(...modalArguments(message, undefined)),
      },
      pick: {
        createQuickPick: () =>
          vscode.window.createQuickPick<PickRow & vscode.QuickPickItem>(),
        verifiedIcon: new vscode.ThemeIcon('verified'),
        openFileIcon: new vscode.ThemeIcon('go-to-file'),
        openExternal: address =>
          vscode.env.openExternal(vscode.Uri.parse(address)),
        templateMetadata: (templateId, cancellation) =>
          bridge.templateMetadata(templateId, cancellation),
        translate,
      },
      options: {
        createQuickPick: () =>
          vscode.window.createQuickPick<OptionRow & vscode.QuickPickItem>(),
        backButton: vscode.QuickInputButtons.Back,
        finishButton: {
          iconPath: new vscode.ThemeIcon('check-all'),
          tooltip: finishTooltip(translate),
        },
        verifiedIcon: new vscode.ThemeIcon('verified'),
      },
      write: (request, cancellation) =>
        writeTemplate(
          request,
          {
            applyTemplate: (applying, onLine, cancelling) =>
              bridge.applyTemplate(applying, onLine, cancelling),
            files: {
              makeScratchFolder: async () => {
                await mkdir(context.globalStorageUri.fsPath, {
                  recursive: true,
                });
                return mkdtemp(
                  path.join(context.globalStorageUri.fsPath, 'template-'),
                );
              },
              ...authoringFiles,
            },
            dialogs: {
              show: modalShown,
              revealLog: () => {
                logTerminal.reveal();
              },
            },
            hasUnsavedChanges: file =>
              vscode.workspace.textDocuments.some(
                document =>
                  document.isDirty &&
                  document.uri.toString() === authoringUriOf(file).toString(),
              ),
            withProgress: (title, work) =>
              Promise.resolve(
                vscode.window.withProgress(
                  {
                    location: vscode.ProgressLocation.Notification,
                    title,
                    cancellable: false,
                  },
                  work,
                ),
              ),
            logLine: line => {
              logger.info(line);
            },
            translate,
          },
          cancellation,
        ),
      files: authoringFiles,
      stored: {
        files: authoringFiles,
        show: modalShown,
        translate,
      },
      slotFolder: slot =>
        path.join(storeRootOf(context.globalStorageUri.fsPath), slot),
      location: {
        createQuickPick: () =>
          vscode.window.createQuickPick<LocationRow & vscode.QuickPickItem>(),
        storeRoot: storedLookup.root,
        store: userDataStore,
        home: storedLookup.home,
        // The store is on this machine, and a window whose folder is in a container must not create it from there.
        ...(vscode.env.remoteName === 'dev-container'
          ? {
              refuseStore: (folder: string) =>
                vscode.FileSystemError.NoPermissions(
                  `permission denied, mkdir '${folder}'`,
                ),
            }
          : {}),
      },
      record: (line, level) => {
        if (level === 'warn') {
          logger.warn(line);
        } else {
          logger.info(line);
        }
      },
      translate,
    };
  }
  /** The editor's file system over the host `authority` names, by the host's path in URI form. */
  function hostFileSystem(authority: string): EditorFileSystem {
    return {
      readDirectory: path =>
        vscode.workspace.fs.readDirectory(
          vscode.Uri.from({scheme: 'vscode-remote', authority, path}),
        ),
    };
  }
  /** The remotes of a Git folder on the host `authority` names, read from its `.git/config` through the editor. */
  function hostRemotesOf(
    authority: string,
  ): (directory: string) => Promise<string | undefined> {
    return async directory => {
      try {
        const bytes = await vscode.workspace.fs.readFile(
          vscode.Uri.from({
            scheme: 'vscode-remote',
            authority,
            path: `${directory}/.git/config`,
          }),
        );
        return remoteLinesOfGitConfig(new TextDecoder().decode(bytes));
      } catch {
        return undefined;
      }
    };
  }
  /** The failure of a command on the local window's Windows folder `folder` whose WSL distro can't be had; none in a remote window. */
  async function distroRefusalFor(folder: string): Promise<string | undefined> {
    if (vscode.env.remoteName !== undefined) {
      return undefined;
    }
    return distroRefusalOf(
      folder,
      wslHosts,
      process.platform,
      translate,
      new AbortController().signal,
    );
  }
  /** Offers to reopen the window's folder in its container, over what the window holds now. */
  function offerReopenFor(
    logger: Logger,
    variant: NotificationVariant = 'folder',
  ): Promise<void> {
    /** Where the configuration of the root `root` is, with external sources when `external`. */
    async function configurationKindOf(
      root: NotificationRoot,
      external: boolean,
    ): Promise<'none' | 'folder' | 'external'> {
      // A root on a plain remote window's host is read through the editor's file system, by its URI path; the
      // external sources are this machine's, whichever root they are asked about.
      const onHost = root.scheme === 'vscode-remote';
      const folder = onHost ? root.path : root.fsPath;
      if (
        external &&
        (await slotOf(storedLookup.root, folder, userDataStore)) !== undefined
      ) {
        return 'external';
      }
      if (
        external &&
        (
          await mirroredFor(
            logger,
            onHost ? hostRemotesOf(root.authority) : undefined,
          )(folder)
        ).length > 0
      ) {
        return 'external';
      }
      return (
        await discoverConfigurations(
          folder,
          onHost ? editorListing(hostFileSystem(root.authority)) : configFiles,
          collate,
        )
      ).length > 0
        ? 'folder'
        : 'none';
    }
    return offerReopen(
      {
        window: {
          remoteName: vscode.env.remoteName,
          workspace: workspaceKindOf(vscode.workspace.workspaceFile),
          folders: windowFolders(),
        },
        global: context.globalState,
        workspace: context.workspaceState,
        configurationKind: async (root, external) =>
          offeredKind(
            await configurationKindOf(root, external),
            () =>
              distroRefusalFor(
                root.scheme === 'vscode-remote' ? root.path : root.fsPath,
              ),
            logger,
          ),
        show: (message, buttons) =>
          vscode.window.showInformationMessage(message, ...buttons),
        reopen: () =>
          withFailureShown(
            () => vscode.commands.executeCommand(commands.reopenInContainer.id),
            vscode.window.showErrorMessage,
          ),
        now: Date.now,
        translate,
        logger,
      },
      variant,
    );
  }
  const kubectl = kubectlHostOf({
    kubectl: nodeEngineHost('kubectl'),
    shell: nodeEngineHost('/bin/sh'),
    platform: process.platform,
    environment: process.env,
  });
  /** The window's one router of the questions an SSH Docker endpoint asks, whose memory and boxes every operation shares. */
  const questionRouter = createQuestionRouter({
    openBox: (prompt, masked) =>
      Promise.resolve(
        vscode.window.showInputBox({
          prompt,
          password: masked,
          ignoreFocusOut: false,
        }),
      ),
    windowFocused: () => vscode.window.state.focused,
    pointAtBox: closed => {
      void vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: boxPointerOf(translate),
        },
        () => closed,
      );
    },
    emptyPrompt: emptyPromptOf(translate),
  });
  /** An askpass relay of `kind` in this user's runtime folder, whose questions go to `askUser`. */
  function openRelayFor(
    kind: string,
    askUser: AskpassRelayPorts['askUser'],
    logLine: (line: string) => void,
  ): Promise<AskpassRelay> {
    const folder = runtimeFolder(process.platform, process.env, os.tmpdir());
    const nonce = randomBytes(16).toString('hex');
    return openAskpassRelay({
      port: nodeEndpointPort(process.platform),
      files: nodeLauncherFiles,
      scheduler: {setTimer: nodeTimer},
      places: {
        endpoint: askpassEndpointPath(process.platform, folder, kind, nonce),
        runtimeFolder: folder,
        runtime: process.execPath,
        program: path.join(context.extensionPath, 'dist', 'askpass.js'),
      },
      newNonce: () => nonce,
      askUser,
      logLine,
    });
  }
  const {openInformationAboutMountPerformance, ...activationCommands} =
    commands;
  const result = await activateContainers({
    table: {commands: activationCommands, standDown},
    deferred: {openInformationAboutMountPerformance},
    standDownTexts: {
      warning: translate(STAND_DOWN_WARNING),
      button: translate(STAND_DOWN_BUTTON),
    },
    standDown: standDownHost(vscode),
    logLevelSetting: () => effectiveSetting(settings.logLevel),
    commands: identifierHost(vscode, manifest),
    sinks: [
      activationLog,
      ...containersAcceptanceSink(process.env, (file, text) => {
        appendFileSync(file, text);
      }),
    ],
    alsoLogTo: attemptLog,
    clock,
    banner: {
      displayName: manifest.displayName,
      extensionVersion: manifest.version,
      editorName: vscode.env.appName,
      editorVersion: vscode.version,
      editorCommit: profile.commit,
    },
    trust: {
      isTrusted: () => vscode.workspace.isTrusted,
      request: async message =>
        (await vscode.workspace.requestWorkspaceTrust({message})) === true,
    },
    gate: logFailure =>
      familySetupPortsOf(vscode, context, {
        displayName: manifest.displayName,
        proposals: enabledApiProposals,
        viewIds: [views.targetsContainers],
        templates: SETUP_TEXT_TEMPLATES,
        translate,
        homeFolder: os.homedir(),
        platform: process.platform,
        dataFolderName: () => Promise.resolve(profile.dataFolderName),
        logFailure,
      }),
    preflight: (logger, mode) => {
      const rancher = rancherPortsOf(
        process.platform,
        process.env,
        os.homedir(),
      );
      const offerPorts = {
        global: context.globalState,
        show: (message: string, buttons: readonly string[]) =>
          vscode.window.showInformationMessage(message, ...buttons),
      };
      const dependencies: PreflightDependencies = {
        platform: process.platform,
        ...(process.platform === 'win32'
          ? {
              windowsReport: (cancellation: AbortSignal) =>
                windowsReportOf(wslReadsOf(), cancellation),
            }
          : {}),
        engineFor: file =>
          withEnvironment(
            nodeEngineHost(file, undefined, spawnPlacement()),
            () => engineEnvironment(engineSources()),
          ),
        dockerPath: () => effectiveSetting(settings.dockerPath),
        dialogs: {
          showError: (message, detail, items) =>
            Promise.resolve(
              vscode.window.showErrorMessage(
                ...modalArguments(message, detail),
                ...items,
              ),
            ),
          showModal: async (icon, message, detail, buttons) =>
            (
              await (
                icon === 'info'
                  ? vscode.window.showInformationMessage
                  : vscode.window.showErrorMessage
              )(...modalArguments(message, detail), ...buttons)
            )?.title,
          openExternal: address =>
            Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(address))),
          installInWSL: async () => {
            await vscode.commands.executeCommand(
              commands.installDockerInWSL.id,
            );
          },
          revealLog: () => {
            logTerminal.reveal();
          },
        },
        translate,
        setTimer: (milliseconds, callback) => {
          const timer = setTimeout(callback, milliseconds);
          return () => {
            clearTimeout(timer);
          };
        },
        clock: Date.now,
        logger,
        searchPath: () => process.env.PATH ?? '',
        dockerHost: () => engineEnvironment(engineSources()).DOCKER_HOST,
        desktopLinuxOffer: offerPorts,
        podmanOffer: {
          ...offerPorts,
          setPodman: () =>
            vscode.workspace
              .getConfiguration()
              .update(
                settings.dockerPath.id,
                PODMAN_PROGRAM,
                vscode.ConfigurationTarget.Global,
              ),
        },
        podmanMachine: program => podmanPortsOf(process.platform, program),
        ...(rancher === undefined
          ? {}
          : {
              rancher,
              rancherOffer: {
                ...offerPorts,
                openDocumentation: () =>
                  vscode.env.openExternal(
                    vscode.Uri.parse(RANCHER_ENGINE_DOCUMENTATION),
                  ),
              },
            }),
        remote: {
          remoteName: () => vscode.env.remoteName,
          showError: async (message, detail, buttons) =>
            (
              await vscode.window.showErrorMessage(
                ...modalArguments(message, detail),
                ...buttons,
              )
            )?.title,
          closeRemote: () =>
            vscode.commands.executeCommand('workbench.action.remote.close'),
          openRecent: () =>
            vscode.commands.executeCommand('workbench.action.openRecent'),
          pick: reshownPickOf(vscode.window),
        },
      };
      const desktop = desktopPortsOf(process.platform);
      const plain: PreflightDependencies = {
        ...dependencies,
        endpoint: (base, cancellation, started) =>
          endpointInEffect(
            engineSources(),
            dependencies,
            base,
            cancellation,
            started,
          ),
        ...(desktop === undefined ? {} : {desktop}),
      };
      const endpointNow = memoizedEndpoint({
        read: cancellation =>
          endpointInEffect(
            engineSources(),
            dependencies,
            engineBaseOf({
              folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
              trusted: vscode.workspace.isTrusted,
            }),
            cancellation,
          ),
        key: cancellation =>
          endpointKeyOf(
            engineSources(),
            dependencies,
            engineBaseOf({
              folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
              trusted: vscode.workspace.isTrusted,
            }),
            cancellation,
          ),
        clock: Date.now,
      });
      const asking = {
        router: questionRouter,
        endpoint: endpointNow,
        openRelay: (
          answering: (question: string) => Promise<string | undefined>,
        ) =>
          openRelayFor(
            'ssh',
            question => answering(question.text),
            line => {
              logger.info(line);
            },
          ),
      };
      return {
        ...plain,
        boxes: questionRouter,
        engineFor: file => askingEngine(plain.engineFor(file), asking, mode),
        observedEngineFor: (file, outcome) =>
          askingEngine(plain.engineFor(file), asking, mode, outcome),
      };
    },
    handlers: served => {
      // The launchers of the `devcontainer` command are made again when they are out of date; a failure is one log line.
      refreshCliBin(
        context.globalStorageUri.fsPath,
        {
          extensionPath: context.extensionPath,
          appRoot: vscode.env.appRoot,
          editorPath: process.execPath,
          quality: profile.quality,
        },
        nodeCliBinFs,
      ).catch((caught: unknown) => {
        served.logger.warn(
          `the devcontainer launchers could not be written: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      });
      const cliBinFolder = cliBinFolderOf(context.globalStorageUri.fsPath);
      const installUserCli = installUserCliCommandOf({
        platform: process.platform,
        home: os.homedir(),
        pathText: process.env.PATH,
        delimiter: path.delimiter,
        cliBinFolder,
        launcher: path.join(cliBinFolder, launcherNameOf(profile.quality)),
        candidates: nodeCandidatePorts,
        ...nodeLinkPorts,
        userPath: userPathOf(runPathProgram),
        writeClipboard: text =>
          Promise.resolve(vscode.env.clipboard.writeText(text)),
        show: dialog => installDialogShown(dialog),
        translate,
        logger: served.logger,
      });
      // The two edit-session commands are registered and hidden; no proposal is requested, so the editor never offers them.
      const dormantCommand = {execute: () => Promise.resolve()};
      function firstFolder(): string | undefined {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      }
      /** The engine a window opened from here is pinned to: the settings' and the current context's. */
      async function windowPinnedEngine(): Promise<PinnedEngine> {
        return pinnedEngineOf(
          withAmbientContext(
            engineEnvironment(engineSources()),
            await currentContext(
              // The context's name and endpoint are read from the local store: no endpoint is reached.
              served.preflightIn('automatic'),
              engineBaseOf({
                folder: firstFolder(),
                trusted: vscode.workspace.isTrusted,
              }),
              new AbortController().signal,
            ),
          ),
        );
      }
      /** What the clone needs of the editor and this machine; the window opens on the engine `engine` gives. */
      function clonePortsOf(
        engine: () => PinnedEngine,
        route?: RoutedHost,
      ): CloneCommandPorts {
        return {
          trust: cloneTrustPorts(),
          engineReady: async () =>
            route === undefined
              ? (await firstCheck(
                  served.preflightIn('command'),
                  engineBaseOf({
                    folder: firstFolder(),
                    trusted: vscode.workspace.isTrusted,
                  }),
                  new AbortController().signal,
                )) === 'proceed'
              : (await route.ports.engine.firstCheck(
                  undefined,
                  route.ports.dialogs,
                  new AbortController().signal,
                )) === 'proceed',
          pickSource: () => pickCloneSource(),
          pickGithub: () => pickGithubRepository(githubPorts, translate),
          precheck: (source, origin, cancellation) =>
            precheck(
              source,
              origin,
              route === undefined
                ? {
                    openRelay: () => openCloneRelay(),
                    runGit: (gitArguments, environment, signal) =>
                      runHostProgram('git', gitArguments, environment, signal),
                  }
                : hostPrecheckPorts(route.host),
              cancellation,
            ),
          cannotAccess: async repository => {
            await vscode.window.showErrorMessage(
              ...modalArguments(
                cloneText('S052', translate, [repository]),
                undefined,
              ),
            );
          },
          currentRepository: () => {
            const payload = windowPayloadOf(vscode.env.remoteAuthority);
            return payload === undefined
              ? undefined
              : volumeTargetOf(payload)?.repositoryPath;
          },
          engine,
          externalConfiguration: async url =>
            (await externalConfigurationFor(url))?.file,
          clearRecoveryNotice: volumeName =>
            clearRecoveryNotice(context.globalState, volumeName),
          outerHop: () =>
            route === undefined ? undefined : encodeAuthority(route.outer),
          recordTyped: payload =>
            storeTypedSource(context.globalState, payload, Date.now()),
          recordSample: url =>
            storeSampleSource(context.globalState, url, Date.now()),
          reload: async uri => {
            await vscode.commands.executeCommand(
              'vscode.openFolder',
              vscode.Uri.parse(uri),
              {forceReuseWindow: true},
            );
          },
          logger: served.logger,
        };
      }
      /** Install Docker in WSL: the checks of what this Windows has, and the install they call for. */
      async function installDockerInWSLCommand(): Promise<void> {
        const reboot: RebootGuardPorts = {
          now: Date.now,
          uptimeSeconds: os.uptime,
          read: () => context.globalState.get<number>(REBOOT_ASKED_KEY),
          write: bootTime => {
            void context.globalState.update(REBOOT_ASKED_KEY, bootTime);
          },
        };
        const session = localSession(process.env);
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: translate(INSTALL_NOTIFICATION_TITLE),
            cancellable: false,
          },
          async progress => {
            await installDockerInWSL(
              {
                ...wslReadsOf(),
                logger: served.logger,
                rebootRequested: () => rebootOwed(reboot),
                rememberRebootAsked: () => {
                  rememberRebootAsked(reboot);
                },
                installElevated: cancellation =>
                  installWslElevated(
                    {spawner: localSpawner, session},
                    cancellation,
                  ),
                terminal: (argv, cancellation) =>
                  runInTerminal(argv, cancellation),
                rebootDialog: async message => {
                  await vscode.window.showInformationMessage(
                    message,
                    {modal: true},
                    'OK',
                  );
                },
                progress: text => {
                  progress.report({message: text});
                },
                showError: message => {
                  void vscode.window.showErrorMessage(message);
                },
              },
              new AbortController().signal,
            );
          },
        );
      }
      /** Install Docker: Docker's page on Linux, the installer of Docker Desktop on Windows and macOS. */
      async function installDockerCommand(): Promise<void> {
        await installDocker({
          platform: process.platform,
          architecture: process.arch,
          storageFolder: context.globalStorageUri.fsPath,
          dockerResolves: () =>
            // Only whether `docker` starts: no endpoint is reached.
            dockerResolves(
              served.preflightIn('automatic'),
              new AbortController().signal,
            ),
          openExternal: address =>
            Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(address))),
          withProgress: (title, work) =>
            Promise.resolve(
              vscode.window.withProgress(
                {
                  location: vscode.ProgressLocation.Notification,
                  title,
                  cancellable: false,
                },
                work,
              ),
            ),
          inform: message => {
            void vscode.window.showInformationMessage(message);
          },
          fail: async (message, buttons) =>
            vscode.window.showErrorMessage(message, ...buttons),
          question: (message, buttons) =>
            questionIn(vscode.window, message, buttons),
          download: async (address, destination) => {
            await mkdir(path.dirname(destination), {recursive: true});
            await downloadInstaller(nodeDownloadHost(), address, destination);
          },
          startInstaller: file => spawnInstaller(file),
          uniqueName: () => randomUUID(),
          openDiskImage: async (file, taskName) => {
            // The end is watched before the task starts, so that a task that ends at once is not missed.
            const ended = new Promise<void>(resolve => {
              const watching = vscode.tasks.onDidEndTaskProcess(event => {
                if (
                  event.execution.task.name === taskName &&
                  event.execution.task.source === 'Dev Containers'
                ) {
                  watching.dispose();
                  resolve();
                }
              });
            });
            await vscode.tasks.executeTask(
              new vscode.Task(
                {type: 'process'},
                vscode.TaskScope.Global,
                taskName,
                'Dev Containers',
                new vscode.ProcessExecution('open', [file]),
              ),
            );
            await ended;
          },
          report: line => {
            served.logger.info(line);
          },
          translate,
          join: (folder, file) => path.join(folder, file),
        });
      }
      /**
       * The input box of Clone GitHub Pull Request in Container Volume: S422 for its placeholder and S164 for its
       * message, which S213 replaces while the text fails the live check, with Enter a no-op meanwhile; the text
       * entered, or nothing when it was closed.
       */
      function askPullRequestUrl(): Promise<string | undefined> {
        const inputBox = vscode.window.createInputBox();
        inputBox.placeholder = cloneText('S422', translate);
        inputBox.prompt = cloneText('S164', translate);
        inputBox.onDidChangeValue(value => {
          inputBox.validationMessage = passesLiveShape(value)
            ? undefined
            : {
                message: cloneText('S213', translate),
                severity: vscode.InputBoxValidationSeverity.Error,
              };
        });
        return new Promise(resolve => {
          inputBox.onDidAccept(() => {
            if (passesLiveShape(inputBox.value)) {
              resolve(inputBox.value);
              inputBox.dispose();
            }
          });
          inputBox.onDidHide(() => {
            resolve(undefined);
            inputBox.dispose();
          });
          inputBox.show();
        });
      }
      /** Clone GitHub Pull Request in Container Volume's command, over the editor, GitHub's API and this machine. */
      function pullRequestCommand(): CommandHandler {
        let engine: PinnedEngine = {};
        return {
          execute: async () => {
            engine = await windowPinnedEngine();
            const ports = clonePortsOf(() => engine);
            await clonePullRequestInUniqueVolume(
              {
                trust: ports.trust,
                cloneBase: githubCloneBaseOf(process.env),
                engineReady: () => ports.engineReady(),
                askUrl: askPullRequestUrl,
                invalidUrl: async text => {
                  await vscode.window.showInformationMessage(
                    ...modalArguments('', cloneText('S212', translate, [text])),
                  );
                },
                headInaccessible: async () => {
                  await vscode.window.showInformationMessage(
                    ...modalArguments('', cloneText('S051', translate)),
                  );
                },
                lookup: {
                  apiBase: githubApiOf(process.env),
                  timeoutSignal: milliseconds =>
                    AbortSignal.timeout(milliseconds),
                  get: async (url, token, cancellation) => {
                    try {
                      const response = await fetch(url, {
                        headers: {
                          accept: 'application/vnd.github+json',
                          ...(token === undefined
                            ? {}
                            : {authorization: `Bearer ${token}`}),
                        },
                        signal: cancellation,
                      });
                      const body: unknown = await response
                        .json()
                        .catch((): unknown => undefined);
                      return {status: response.status, body};
                    } catch {
                      return {status: 0, body: undefined};
                    }
                  },
                  signIn: async () =>
                    (
                      await vscode.authentication.getSession(
                        'github',
                        ['repo'],
                        {createIfNone: true},
                      )
                    ).accessToken,
                },
                currentRepository: () => ports.currentRepository(),
                engine: () => ports.engine(),
                reload: uri => ports.reload(uri),
                logger: ports.logger,
              },
              new AbortController().signal,
            );
          },
        };
      }
      /** The window's own remote authority when it is an SSH or tunnel window, which an explore window's authority is nested in. */
      function routedAuthority(): string | undefined {
        const remoteName = vscode.env.remoteName;
        return remoteName === 'ssh-remote' || remoteName === 'tunnel'
          ? vscode.env.remoteAuthority
          : undefined;
      }
      /** Explore in Dev Container on a row of the Dev Volumes view: the row's volume, with no picker. */
      const exploreRow = exploreRowOf({
        engine: () => volumeEngine?.(),
        pinned: windowPinnedEngine,
        outer: routedAuthority,
        reload: async address => {
          await vscode.commands.executeCommand(
            'vscode.openFolder',
            vscode.Uri.parse(address),
            {forceReuseWindow: true},
          );
        },
        refresh: async () => {
          try {
            await vscode.commands.executeCommand(
              'remote-containers.explorerVolumesRefresh',
            );
          } catch (caught) {
            served.logger.info(
              `the Dev Volumes view was not refreshed: ${caught instanceof Error ? caught.message : String(caught)}`,
            );
          }
        },
        report: line => {
          served.logger.info(line);
        },
        cancellation: new AbortController().signal,
      });
      /** Explore a Volume in a Dev Container: the picker of the daemon's volumes, and the window of the one picked. */
      async function exploreVolume(preselected?: string): Promise<void> {
        const remoteName = vscode.env.remoteName;
        const routed =
          remoteName === 'ssh-remote' || remoteName === 'tunnel'
            ? await routedHost()
            : undefined;
        if (routed?.kind === 'refused') {
          await vscode.window.showErrorMessage(
            ...modalArguments(translate(HOST_TEMPLATES.refused), routed.reason),
          );
          return;
        }
        // The engine of a routed window is the host's: what this machine pins does not reach it.
        const engine = routed === undefined ? await windowPinnedEngine() : {};
        const preflight =
          routed === undefined
            ? served.preflightIn('command')
            : {
                ...served.preflightIn('command'),
                engineFor: (file: string) =>
                  withEnvironment(
                    routed.host.engineFor(file),
                    () => routed.environment,
                  ),
              };
        const listing =
          routed === undefined
            ? volumeListing
            : volumeListingOver?.(file => preflight.engineFor(file));
        await inspectVolume({
          ...(preselected === undefined ? {} : {preselected}),
          engineReady: async () =>
            (await firstCheck(
              preflight,
              engineBaseOf({
                folder: firstFolder(),
                trusted: vscode.workspace.isTrusted,
              }),
              new AbortController().signal,
            )) === 'proceed',
          volumes: () =>
            listing?.volumes() ??
            Promise.reject(new Error('the engine is not ready')),
          pick: async rows => {
            const picked = await vscode.window.showQuickPick(
              rows.map(entry => ({...entry})),
              {placeHolder: translate(INSPECT_TEMPLATES.S319)},
            );
            return rows.find(entry => entry.volumeName === picked?.volumeName);
          },
          createdAt: date => filled(translate, INSPECT_TEMPLATES.S419, [date]),
          engine: () => engine,
          ...(routed === undefined ? {} : {outer: routed.authority}),
          reload: async address => {
            await vscode.commands.executeCommand(
              'vscode.openFolder',
              vscode.Uri.parse(address),
              {forceReuseWindow: true},
            );
          },
          report: line => {
            served.logger.info(line);
          },
        });
      }
      /** Clone Repository in Container Volume's command, over the editor and this machine. */
      function cloneCommand(): CommandHandler {
        return {
          execute: argument =>
            cloneCommandOf(
              {
                remoteName: () => vscode.env.remoteName,
                hostRoute,
                refused: async reason => {
                  await vscode.window.showErrorMessage(
                    ...modalArguments(
                      translate(HOST_TEMPLATES.refused),
                      reason,
                    ),
                  );
                },
                pinnedEngine: windowPinnedEngine,
                portsOf: clonePortsOf,
              },
              argument,
            ),
        };
      }
      /** The Docker program of `dev.containers.dockerPath` as this machine starts it. */
      function configuredDockerFile(): string {
        return fileOf(
          executableOf(
            vscode.workspace.getConfiguration().get(settings.dockerPath.id),
            undefined,
            process.platform,
          ),
        );
      }
      /** The folder-name box and the clone this window is connected to, which the clones into a volume share. */
      function folderBoxPorts(): Pick<
        IntoVolumePorts,
        'folderName' | 'currentClone'
      > {
        return {
          folderName: async defaultFolder =>
            vscode.window.showInputBox({
              value: defaultFolder,
              prompt: cloneText('S166', translate),
            }),
          currentClone: () => {
            const payload = windowPayloadOf(vscode.env.remoteAuthority);
            if (payload === undefined) {
              return undefined;
            }
            const target = volumeTargetOf(payload);
            return target === undefined
              ? undefined
              : {
                  repositoryPath: target.repositoryPath,
                  volumeName: target.volumeName,
                  folder: target.folder,
                };
          },
        };
      }
      /** Clone Repository in Volume on the row of a volume of the Dev Volumes view. */
      function cloneInVolumeCommand(): CommandHandler {
        return {
          execute: async argument => {
            const engine = await windowPinnedEngine();
            await cloneInRowVolume(
              {...clonePortsOf(() => engine), ...folderBoxPorts()},
              new AbortController().signal,
              plainVolumeNameOf(argument),
            );
          },
        };
      }
      /** Clone Repository in Named Container Volume's command, over the editor and this machine. */
      function namedCloneCommand(): CommandHandler {
        let engine: PinnedEngine = {};
        return {
          execute: async () => {
            engine = await windowPinnedEngine();
            const dockerPath = configuredDockerFile();
            const host = withEnvironment(nodeEngineHost(dockerPath), () =>
              engineEnvironment(engineSources()),
            );
            async function engineStep(argv: readonly string[]) {
              return stepOf(
                {
                  engine: host,
                  options: {cancellation: new AbortController().signal},
                },
                argv,
              );
            }
            await cloneInNamedVolume(
              {
                ...clonePortsOf(() => engine),
                namedVolumes: async () => {
                  const listed = await engineStep(namedVolumeListArguments());
                  if (!listed.succeeded) {
                    return [];
                  }
                  const names = listed.stdout
                    .split('\n')
                    .filter(name => name !== '');
                  if (names.length === 0) {
                    return [];
                  }
                  const dated = await engineStep(
                    namedVolumeInspectArguments(names),
                  );
                  return dated.succeeded ? namedVolumesOf(dated.stdout) : [];
                },
                pickVolume: volumes => pickNamedVolume(volumes),
                volumeName: async () =>
                  vscode.window.showInputBox({
                    value: VOLUME_NAME_DEFAULT,
                    prompt: cloneText('S167', translate),
                    validateInput: name => volumeNameMessageOf(name, translate),
                  }),
                volumeExists: async name =>
                  (await engineStep(volumeInspectArguments(name))).succeeded,
                volumeAlreadyExists: async () => {
                  await vscode.window.showErrorMessage(
                    '',
                    {
                      modal: true,
                      detail: cloneText('S395', translate),
                    },
                    'OK',
                  );
                },
                ...folderBoxPorts(),
              },
              new AbortController().signal,
            );
          },
        };
      }
      /** New Dev Container's command, over the editor and this machine. */
      function newDevContainerCommand(): CommandHandler {
        return {
          execute: async () => {
            const engine = await windowPinnedEngine();
            const dockerPath = configuredDockerFile();
            const stepPorts = {
              engine: withEnvironment(nodeEngineHost(dockerPath), () =>
                engineEnvironment(engineSources()),
              ),
              options: {cancellation: new AbortController().signal},
            };
            await newDevContainer({
              engineReady: () => clonePortsOf(() => engine).engineReady(),
              makeScratch: async () => {
                await mkdir(context.globalStorageUri.fsPath, {recursive: true});
                return mkdtemp(
                  path.join(context.globalStorageUri.fsPath, 'new-container-'),
                );
              },
              removeScratch: folder =>
                rm(folder, {recursive: true, force: true}),
              wizard: folder =>
                runWizard(
                  {
                    title: translate('Select Dev Container Configuration'),
                    folder,
                  },
                  {
                    ...withoutLocation(wizardPorts),
                    files: hostFiles(),
                    naming: {volumes: () => existingVolumes(stepPorts)},
                  },
                  new AbortController().signal,
                ),
              fill: (name, folder) =>
                fillTemplateVolume(
                  {
                    ...stepPorts,
                    logger: served.logger,
                    settings: () =>
                      bootstrapSettingsOf({
                        image: effectiveSetting(settings.bootstrapImage),
                        pull: effectiveSetting(settings.bootstrapImagePull),
                        socketPath: effectiveSetting(settings.dockerSocketPath),
                      }),
                    buildContext: () =>
                      writeBuildContext(contextSources(), os.tmpdir()),
                  },
                  name,
                  folder,
                ),
              record: payload =>
                storeTemplateVolume(context.globalState, payload, Date.now()),
              engine: () => engine,
              reload: async uri => {
                await vscode.commands.executeCommand(
                  'vscode.openFolder',
                  vscode.Uri.parse(uri),
                  {forceReuseWindow: true},
                );
              },
              logger: served.logger,
            });
          },
        };
      }
      /** The volume pick: the create row first, then the named volumes; the picked name, `null` for a new volume, or nothing when the pick closes. */
      function pickNamedVolume(
        volumes: readonly NamedVolumeFact[],
      ): Promise<string | null | undefined> {
        const picker = vscode.window.createQuickPick();
        picker.placeholder = cloneText('S318', translate);
        const rows = namedVolumeRowsOf(
          volumes.map(volume => ({
            name: volume.name,
            created:
              volume.created === undefined ||
              Number.isNaN(Date.parse(volume.created))
                ? undefined
                : new Date(volume.created),
          })),
          translate,
        );
        picker.items = rows.map(entry => ({
          label: entry.label,
          description: entry.description,
        }));
        return new Promise(resolve => {
          picker.onDidAccept(() => {
            const item = picker.selectedItems[0] ?? picker.items[0];
            const index =
              item === undefined
                ? -1
                : picker.items.findIndex(other => other === item);
            const entry = index === -1 ? undefined : rows[index];
            resolve(entry?.volume ?? null);
            picker.dispose();
          });
          picker.onDidHide(() => {
            resolve(undefined);
            picker.dispose();
          });
          picker.show();
        });
      }
      /** Try a Dev Container Sample: the picker of the table's repositories, and the clone of the one picked. */
      async function trySampleCommand(): Promise<void> {
        const engine = await windowPinnedEngine();
        const ports = clonePortsOf(() => engine);
        await trySample({
          engineReady: () => ports.engineReady(),
          trusted: () => vscode.workspace.isTrusted,
          pick: async (rows, placeholder) =>
            vscode.window.showQuickPick(
              rows.map(each => ({...each})),
              {placeHolder: placeholder},
            ),
          confirm: async (message, buttons) =>
            (
              await vscode.window.showWarningMessage(
                ...modalArguments(message, undefined),
                ...buttons.map((title, index) => ({
                  title,
                  isCloseAffordance: index === buttons.length - 1,
                })),
              )
            )?.title,
          clone: address => cloneSample(ports, address),
          translate,
        });
      }
      /** Opens the repository an "Open in Dev Containers" link names, or shows why the link can't be used. */
      async function openCloneLink(uri: vscode.Uri): Promise<void> {
        const text = uri.toString();
        const request = linkRequestOf(
          {scheme: uri.scheme, path: uri.path, query: uri.query, text},
          {
            editorScheme: vscode.env.uriScheme,
            isUri: candidate => {
              try {
                vscode.Uri.parse(candidate, true);
                return true;
              } catch {
                return false;
              }
            },
          },
        );
        if (request.kind === 'ignored') {
          return;
        }
        if (request.kind === 'refused') {
          served.logger.info(`the link was refused: ${request.text}`);
          await vscode.window.showErrorMessage(
            ...modalArguments(
              cloneText(request.text, translate, [text]),
              undefined,
            ),
          );
          return;
        }
        const engine = await windowPinnedEngine();
        await cloneFromLink(
          clonePortsOf(() => engine),
          request.source,
          request.repeated,
          new AbortController().signal,
        );
      }
      context.subscriptions.push(
        vscode.window.registerUriHandler({
          handleUri: uri => {
            // The link's own text may carry a user and a password, so only the failure's kind is logged.
            openCloneLink(uri).catch((caught: unknown) => {
              served.logger.error(
                `the link could not be handled: ${caught instanceof Error ? caught.name : 'unknown failure'}`,
              );
            });
          },
        }),
      );
      /** The ports of the GitHub source, over the installed extensions. */
      const githubPorts = {
        installed: (extensionId: string) =>
          vscode.extensions.getExtension(extensionId) !== undefined,
        activate: (extensionId: string) =>
          Promise.resolve(
            vscode.extensions.getExtension(extensionId)?.activate(),
          ),
        logger: served.logger,
      };
      /**
       * The source pick: the row that clones the typed text, once there is text, and the GitHub row when it is
       * offered; what was chosen, or nothing for Escape.
       */
      function pickCloneSource(): Promise<
        {kind: 'typed'; text: string} | {kind: 'github'} | undefined
      > {
        const offer = githubOfferOf(
          githubPorts,
          vscode.env.remoteName !== undefined,
        );
        const picker = vscode.window.createQuickPick<
          vscode.QuickPickItem & {source?: 'url' | 'github'}
        >();
        picker.placeholder = cloneText('sourcePlaceholder', translate);
        function show(value: string): void {
          picker.items = sourceRowsOf(value, translate, offer).map(sourceRow =>
            sourceRow.kind === 'separator'
              ? {
                  label: sourceRow.label,
                  kind: vscode.QuickPickItemKind.Separator,
                }
              : {
                  label: sourceRow.label,
                  description: sourceRow.description,
                  source: sourceRow.kind,
                  ...(sourceRow.kind === 'github'
                    ? {iconPath: new vscode.ThemeIcon('github')}
                    : {}),
                },
          );
          const first = picker.items.find(item => item.source !== undefined);
          picker.activeItems = first === undefined ? [] : [first];
        }
        show('');
        picker.onDidChangeValue(show);
        return new Promise(resolve => {
          picker.onDidAccept(() => {
            const chosen = picker.selectedItems[0] ?? picker.activeItems[0];
            resolve(
              chosen?.source === 'github'
                ? {kind: 'github'}
                : chosen?.source === 'url'
                  ? {kind: 'typed', text: chosen.description ?? ''}
                  : undefined,
            );
            picker.dispose();
          });
          picker.onDidHide(() => {
            resolve(undefined);
            picker.dispose();
          });
          picker.show();
        });
      }
      /** The askpass relay of a clone's check, its endpoint in this user's runtime folder. */
      function openCloneRelay(): Promise<AskpassRelay> {
        return openRelayFor(
          'clone',
          question => askCloneQuestion(question),
          line => {
            served.logger.info(line);
          },
        );
      }
      /** One question of a clone's check, shown as its kind says; the answer, or nothing when dismissed. */
      async function askCloneQuestion(question: {
        surface: ClonePromptSurface;
        text: string;
      }): Promise<string | undefined> {
        if (question.surface === 'hostKeyPick') {
          const proceed = cloneText('hostKeyContinue', translate);
          const picked = await vscode.window.showQuickPick([proceed], {
            placeHolder: question.text,
            ignoreFocusOut: false,
          });
          return picked === proceed ? 'yes' : undefined;
        }
        return vscode.window.showInputBox({
          prompt: question.text,
          password: question.surface === 'maskedInput',
          ignoreFocusOut: true,
        });
      }
      function rebuildHandler(buildNoCache: boolean): () => Promise<void> {
        return rebuildContainer(
          {
            window: {
              admits: commandId =>
                admitsWindow(manifest, commandId, vscode.env.remoteName),
              remoteAuthority: () => vscode.env.remoteAuthority,
              reload: () =>
                vscode.commands.executeCommand('workbench.action.reloadWindow'),
            },
            intents: rebuildHandoffs,
            shutdown: {leave: () => windowShutdown.leave()},
            logger: served.logger,
          },
          {buildNoCache},
        );
      }
      const bridge = bridgeFor(process.env, served.logger);
      const authoringFiles = routedFiles(
        hostFiles(),
        windowFiles(
          vscode.workspace.fs,
          {
            file: vscode.FileType.File,
            directory: vscode.FileType.Directory,
          },
          authoringUriOf,
        ),
        containerFolder,
      );
      const wizardPorts = wizardPortsOf(served.logger, authoringFiles);
      const wizardFor = wizardRunnerOf(wizardPorts);
      // An open command authors in the folder it opens: in a saved multi-root workspace, its file's folder.
      function windowRoots(): string[] {
        return (
          savedWorkspaceOf(windowFolders(), vscode.workspace.workspaceFile)
            ?.roots ?? []
        );
      }
      const authoring = {
        execute: (folder: string) => wizardFor(folder, windowRoots()),
      };
      const continuation = {
        wizard: wizardFor,
        openPreview: (file: string) =>
          vscode.window.showTextDocument(authoringUriOf(file), {
            preview: true,
          }),
        offerReopen: (variant: NotificationVariant) => {
          offerReopenFor(served.logger, variant).catch((caught: unknown) => {
            served.logger.error(
              `the reopen notification failed: ${caught instanceof Error ? caught.message : String(caught)}`,
            );
          });
        },
        logger: served.logger,
      };
      const configSurfaces = configSurfacesOf(
        {
          createQuickPick: () => vscode.window.createQuickPick(),
          showWarningMessage: (message, options, ...items) =>
            vscode.window.showWarningMessage(message, options, ...items),
          showTextDocument: (file, options) =>
            vscode.window.showTextDocument(vscode.Uri.file(file), options),
          iconOf: name => new vscode.ThemeIcon(name),
        },
        {
          showError: (message, detail, items) =>
            Promise.resolve(
              vscode.window.showErrorMessage(
                ...modalArguments(message, detail),
                ...items,
              ),
            ),
          revealLog: () => {
            logTerminal.reveal();
          },
        },
        served.logger,
      );
      /** What the Reopen command reads of the machine its folder is on: this one, or the host of an SSH window. */
      interface ReopenOver {
        preflight: ReturnType<typeof served.preflightIn>;
        bridge: CliBridge;
        files: ConfigFiles;
        readText: (file: string) => Promise<string | undefined>;
        readWorkspaceFile: ReopenPorts['readWorkspaceFile'];
        serializedFile: (file: string) => SerializedUri;
      }
      function reopenPortsOver(
        over: ReopenOver,
      ): Omit<ReopenPorts, 'hostRoute' | 'distroRoute' | 'distroRefusal'> {
        /** The first check's host of each folder in the run that checks it; the read of that run asks the same one. */
        const decidedHosts = new Map<string, Promise<FirstCheckHost>>();
        /**
         * Where the checks of `base` run, decided once for the run: the check starts a run's decision and the read
         * after it awaits that one. A read with no check before it decides for itself.
         */
        function decidedHostOf(
          base: string | undefined,
          signal: AbortSignal,
          starting: boolean,
        ): Promise<FirstCheckHost> {
          const key = base ?? '';
          const earlier = starting ? undefined : decidedHosts.get(key);
          if (earlier !== undefined) {
            return earlier;
          }
          const decided = firstCheckHostOf(
            vscode.env.remoteName === undefined ? base : undefined,
            wslHosts,
            process.platform,
            signal,
          );
          decidedHosts.set(key, decided);
          return decided;
        }
        const ports: Omit<
          ReopenPorts,
          'hostRoute' | 'distroRoute' | 'distroRefusal'
        > = {
          platformOf: programPlatformOf,
          clientPath: path,
          requirements: {
            daemonFigures: (base, cancellation) =>
              daemonFigures(over.preflight, base, cancellation),
            containerRequirements: (base, identity, cancellation) =>
              containerRequirements(
                over.preflight,
                base,
                identity,
                cancellation,
              ),
            imageMissing: (base, image, cancellation) =>
              imageMissingReason(over.preflight, base, image, cancellation),
            readText: file => over.readText(file),
            confirm: async (message, detail, acceptLabel) =>
              (await vscode.window.showWarningMessage(
                ...modalArguments(message, detail),
                acceptLabel,
              )) === acceptLabel,
            translate,
            logger: served.logger,
          },
          authoring,
          gate: {
            missing: served.missing,
            setupAgain: () => served.setupAgain(),
            logger: served.logger,
          },
          window: {
            remoteName: () => vscode.env.remoteName,
            admits: commandId =>
              admitsWindow(manifest, commandId, vscode.env.remoteName, {
                [contextKeys.isRecoveryContainer.id]:
                  recoveryWindowTargetOf(vscode.env.remoteAuthority) !==
                  undefined,
              }),
            folders: windowFolders,
            workspaceFile: () => {
              const file = vscode.workspace.workspaceFile;
              return file === undefined
                ? undefined
                : {scheme: file.scheme, fsPath: file.fsPath, path: file.path};
            },
            serializedFile: over.serializedFile,
            recoveryRetry: () => recoveryRetryUriOf(vscode.env.remoteAuthority),
            reopenAt: uri =>
              vscode.commands.executeCommand(
                'vscode.openFolder',
                vscode.Uri.parse(uri),
                {forceReuseWindow: true},
              ),
          },
          informModal: text =>
            vscode.window.showInformationMessage(...modalArguments('', text)),
          readWorkspaceFile: over.readWorkspaceFile,
          confirmModal: async text => {
            const proceed = translate('Continue');
            return (
              (await vscode.window.showInformationMessage(
                ...modalArguments('', text),
                proceed,
              )) === proceed
            );
          },
          translate,
          ensureTrusted: commandTitle =>
            ensureTrusted(served.trust, {
              translate,
              logger: served.logger,
              setupAgain: () => served.setupAgain(),
              commandTitle,
            }),
          intents: rebuildHandoffs,
          now: Date.now,
          config: {
            files: over.files,
            surfaces: configSurfaces,
            composeCheck: (base, dialogs, cancellation) =>
              composeCheck(
                {
                  ...over.preflight,
                  dialogs: {
                    ...over.preflight.dialogs,
                    ...dialogs,
                    openExternal: address =>
                      Promise.resolve(
                        vscode.env.openExternal(vscode.Uri.parse(address)),
                      ),
                  },
                  composePath: () =>
                    effectiveSetting(settings.dockerComposePath),
                },
                engineBaseOf({
                  folder: base,
                  trusted: vscode.workspace.isTrusted,
                }),
                cancellation,
              ),
            compare: collate,
            stored: folder => storedCandidate(storedLookup, folder),
            mirrored: mirroredFor(served.logger),
            programSpawns: (dockerPath, cancellation) =>
              programSpawns(
                file => over.preflight.engineFor(file),
                dockerPath,
                cancellation,
                (milliseconds, callback) => {
                  const timer = setTimeout(callback, milliseconds);
                  return () => {
                    clearTimeout(timer);
                  };
                },
              ),
            useTemplate: folder =>
              addConfiguration(continuation, folder, windowRoots()),
            translate,
          },
          settings: {
            dockerPath: () => effectiveSetting(settings.dockerPath),
            mountGitWorktreeCommonDir: () =>
              effectiveSetting(settings.experimentalMountGitWorktreeCommonDir),
            defaultFeatures: () => effectiveSetting(settings.defaultFeatures),
            lockfile: () => effectiveSetting(settings.lockfile),
          },
          engine: {
            firstCheck: async (base, dialogs, cancellation) => {
              const signal = cancellation ?? new AbortController().signal;
              const stamp = engineCheckStamper(over.preflight.logger, () =>
                over.preflight.clock(),
              );
              stamp('start');
              const host = await decidedHostOf(base, signal, true);
              stamp('host');
              if (host.kind === 'refused') {
                over.preflight.logger.error(
                  `the WSL distro for ${String(base)} could not be had for the Docker check`,
                );
                return 'stopped';
              }
              return firstCheck(
                hostCheckDependencies(
                  {...over.preflight, dialogs, stamp},
                  host,
                ),
                base,
                signal,
              );
            },
            pinnedEngine: windowPinnedEngine,
          },
          dialogs: over.preflight.dialogs,
          progress: {
            showProgress: (title, until, cancel) => {
              void vscode.window.withProgress(
                {
                  location: vscode.ProgressLocation.Notification,
                  title,
                  cancellable: true,
                },
                (progress, token) => {
                  token.onCancellationRequested(cancel);
                  return until;
                },
              );
            },
            setTimer: (milliseconds, callback) =>
              over.preflight.setTimer(milliseconds, callback),
            translate,
          },
          bridge: over.bridge,
          readBridge: async (folder, cancellation) => {
            const host = await decidedHostOf(folder, cancellation, false);
            if (host.kind === 'refused') {
              return {
                readConfiguration: () =>
                  Promise.resolve({
                    kind: 'spawnFailed',
                    message: `the WSL distro for ${folder} could not be had for the configuration read`,
                  }),
              };
            }
            return host.kind === 'distro' && wslHosts !== undefined
              ? distroReadingBridge(
                  host,
                  wslHosts.mapper,
                  wslHosts.cliFor(host.distro, wslHosts.engineSettings()),
                )
              : over.bridge;
          },
          clock: Date.now,
          problematic: {
            manifest: {
              environment: process.env,
              download: downloadTextOver((address, init) =>
                fetch(address, init),
              ),
              ...manifestStoreOf(context.globalStorageUri.fsPath),
              now: Date.now,
              setTimer: (milliseconds, callback) => {
                const timer = setTimeout(callback, milliseconds);
                return () => {
                  clearTimeout(timer);
                };
              },
              translate,
              logger: served.logger,
            },
            warn: async (message, detail, learnMore, cancel) => {
              const chosen = await vscode.window.showWarningMessage(
                ...modalArguments(message, detail),
                ...(learnMore === undefined ? [] : [{title: learnMore}]),
                {title: cancel, isCloseAffordance: true},
              );
              return learnMore !== undefined && chosen?.title === learnMore
                ? 'learnMore'
                : 'cancel';
            },
            openExternal: address =>
              vscode.env.openExternal(vscode.Uri.parse(address)),
          },
          opener: {
            executeCommand: (command, ...parameters) =>
              vscode.commands.executeCommand(command, ...parameters),
            addressOf: parts => vscode.Uri.from(parts),
          },
          shutdown: {
            leave: () => windowShutdown.leave(),
            handOver: payload => windowShutdown.handOver(payload),
            releaseHandOver: () => windowShutdown.releaseHandOver(),
          },
          handOverChosen: (folder, configFile) =>
            handOverChosen(ports, folder, configFile),
          logger: served.logger,
        };
        return ports;
      }
      const bytesText = new TextDecoder();
      /** The text of a file, or none when it cannot be read; `read` reads it in the machine the folder is on. */
      function textReader(
        read: (file: string) => PromiseLike<Uint8Array>,
      ): (file: string) => Promise<string | undefined> {
        return file =>
          Promise.resolve(read(file)).then(
            bytes => bytesText.decode(bytes),
            () => undefined,
          );
      }
      /** The workspace file as `readText` reads it, in the shape the command's check takes. */
      function workspaceFileReader(
        read: (file: string) => PromiseLike<Uint8Array>,
      ): ReopenPorts['readWorkspaceFile'] {
        return async file => {
          try {
            return {kind: 'text', text: bytesText.decode(await read(file))};
          } catch (caught) {
            return {
              kind: 'unreadable',
              message:
                caught instanceof Error ? caught.message : String(caught),
            };
          }
        };
      }
      const localFileSystem = {
        readFile: (file: string) => readFile(file),
      };
      const localReopen = reopenPortsOver({
        preflight: served.preflightIn('command'),
        bridge,
        files: configFiles,
        readText: textReader(localFileSystem.readFile),
        readWorkspaceFile: workspaceFileReader(localFileSystem.readFile),
        serializedFile: file => serializedUriOf(vscode.Uri.file(file)),
      });
      /** The host of this window, made from the editor's exec server for its remote authority, or why it could not be. */
      async function routedHost(): Promise<
        | {kind: 'refused'; reason: string}
        | {
            kind: 'host';
            host: SshHost;
            outer: DecodedTarget;
            authority: string;
            environment: Record<string, string>;
          }
      > {
        const authority = vscode.env.remoteAuthority;
        const outer =
          authority === undefined ? undefined : decodeAuthority(authority);
        if (
          authority === undefined ||
          outer === undefined ||
          'malformed' in outer
        ) {
          return {
            kind: 'refused',
            reason: 'the window has no remote authority to reach its host by',
          };
        }
        let server: ExecServer;
        try {
          server = (await vscode.workspace.getRemoteExecServer(
            authority,
          )) as ExecServer;
        } catch (caught) {
          return {
            kind: 'refused',
            reason: caught instanceof Error ? caught.message : String(caught),
          };
        }
        if (sshHosts === undefined) {
          return {kind: 'refused', reason: 'the extension is not ready'};
        }
        const host = await sshHosts.hostOf(server, outer);
        return 'detail' in host
          ? {kind: 'refused', reason: host.detail}
          : {
              kind: 'host',
              host,
              outer,
              authority,
              environment: sshHosts.engineSettings(),
            };
      }
      /** The ports of the host of this window, made from the editor's exec server for its remote authority. */
      async function hostRoute(): Promise<HostRouteOutcome> {
        const found = await routedHost();
        if (found.kind === 'refused') {
          return found;
        }
        const {host, outer, authority: remoteAuthority, environment} = found;
        return {
          kind: 'routed',
          outer,
          host,
          ports: remotePortsOf(
            remoteAuthority,
            file => withEnvironment(host.engineFor(file), () => environment),
            host.cliFor(environment),
          ),
        };
      }
      /** The ports of this Remote - WSL window's own distro, reached through `wsl.exe` with no exec server. */
      function distroRoute(): Promise<DistroRouteOutcome> {
        return distroRouteOf(
          vscode.env.remoteAuthority,
          wslHosts,
          (hosts, distro, remoteAuthority) => {
            const environment = hosts.engineSettings();
            return remotePortsOf(
              remoteAuthority,
              file =>
                withEnvironment(
                  wslEngineHost(hosts.runner, distro, file),
                  () => environment,
                ),
              hosts.cliFor(distro, environment),
            );
          },
          new AbortController().signal,
        );
      }
      /**
       * The ports over the host of the remote window `remoteAuthority`: its files read through the editor, and the
       * engine and the CLI that run there. Routed ports are never routed again.
       */
      function remotePortsOf(
        remoteAuthority: string,
        engineFor: (file: string) => EngineHost,
        hostBridge: CliBridge,
      ): ReopenPorts {
        function remoteUri(file: string): vscode.Uri {
          return vscode.Uri.from({
            scheme: 'vscode-remote',
            authority: remoteAuthority,
            path: file,
          });
        }
        function readRemote(file: string): PromiseLike<Uint8Array> {
          return vscode.workspace.fs.readFile(remoteUri(file));
        }
        const routedOnce = {
          kind: 'refused',
          reason: 'the host of a window is routed once',
        } as const;
        return {
          ...reopenPortsOver({
            preflight: {...served.preflightIn('command'), engineFor},
            bridge: hostBridge,
            files: configFilesOf(
              {
                readDirectory: folder =>
                  vscode.workspace.fs.readDirectory(remoteUri(folder)),
                readFile: readRemote,
                stat: file => vscode.workspace.fs.stat(remoteUri(file)),
              },
              vscode.FileType,
            ),
            readText: textReader(readRemote),
            readWorkspaceFile: workspaceFileReader(readRemote),
            serializedFile: file => serializedUriOf(remoteUri(file)),
          }),
          hostRoute: () => Promise.resolve(routedOnce),
          distroRoute: () => Promise.resolve(routedOnce),
          distroRefusal: () => Promise.resolve(undefined),
        };
      }
      const reopenPorts: ReopenPorts = {
        ...localReopen,
        hostRoute,
        distroRoute,
        distroRefusal: distroRefusalFor,
      };
      const reopenHandler = reopenHandlersOf(reopenPorts);
      const rowOpen = rowOpenOf({
        ...reopenPorts,
        window: {
          serializedFile: file => reopenPorts.window.serializedFile(file),
        },
        engineFor: file => served.preflightIn('command').engineFor(file),
        exists: file =>
          Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(file))).then(
            () => true,
            () => false,
          ),
        cancellation: new AbortController().signal,
      });
      const openFolder = openFolderInContainer({
        ...reopenPorts,
        window: {
          ...reopenPorts.window,
          remoteAuthority: () => vscode.env.remoteAuthority,
          homeFolder: () => os.homedir(),
          isTrusted: () => vscode.workspace.isTrusted,
        },
        pickFolder: async start => {
          const [picked] =
            (await vscode.window.showOpenDialog({
              ...folderDialogOptions(translate),
              defaultUri: vscode.Uri.file(start),
            })) ?? [];
          return picked === undefined
            ? undefined
            : {scheme: picked.scheme, fsPath: picked.fsPath};
        },
        noRecentHandoffs,
        kindOf: async fsPath => {
          try {
            const {type} = await vscode.workspace.fs.stat(
              vscode.Uri.file(fsPath),
            );
            return type & vscode.FileType.Directory ? 'folder' : 'file';
          } catch {
            return undefined;
          }
        },
        pick: reshownPickOf(vscode.window),
      });
      const openWorkspace = openWorkspaceInContainer({
        ...reopenPorts,
        window: {
          ...reopenPorts.window,
          remoteAuthority: () => vscode.env.remoteAuthority,
          homeFolder: () => os.homedir(),
        },
        pickWorkspaceFile: async start => {
          const [picked] =
            (await vscode.window.showOpenDialog({
              ...workspaceDialogOptions(translate),
              defaultUri: vscode.Uri.file(start),
            })) ?? [];
          return picked === undefined
            ? undefined
            : {scheme: picked.scheme, fsPath: picked.fsPath};
        },
      });
      const switchContainerHandler = switchContainer({
        ...reopenPorts,
        window: {
          ...reopenPorts.window,
          folders: windowFolders,
          remoteAuthority: () => vscode.env.remoteAuthority,
          isTrusted: () => vscode.workspace.isTrusted,
        },
        lastResolve: () => resolved.lastResolve(),
        askToOpenFolder: async (detail, button) =>
          (await vscode.window.showInformationMessage(
            ...modalArguments('', detail),
            button,
          )) === button,
        openFolder: () => openFolder(),
        reopen: () => reopenHandler()(),
      });
      const reopenOrigin = reopenOriginHandlersOf({
        origin: () =>
          served.missing.includes('resolvers')
            ? undefined
            : windowOriginOf(
                vscode.env.remoteAuthority,
                process.platform,
                vscode.workspace.workspaceFile?.path,
              ),
        folderOpen: () => (vscode.workspace.workspaceFolders ?? []).length > 0,
        attached: () => vscode.env.remoteName === 'attached-container',
        onVolume: () => windowOnVolume(vscode.env.remoteAuthority),
        onSSHVolume: () => volumeOnSSHOf(vscode.env.remoteAuthority),
        opener: reopenPorts.opener,
        inform: text => {
          void vscode.window.showInformationMessage(text);
        },
        translate,
      });
      /** The address of a path in the file system of `root`: a folder of a remote window addresses its own host. */
      function addressIn(
        root: WindowFolder | undefined,
        file: string,
      ): vscode.Uri {
        const folder =
          root === undefined || root.scheme === 'file'
            ? undefined
            : (vscode.workspace.workspaceFolders ?? []).find(
                each =>
                  each.uri.scheme === root.scheme &&
                  each.uri.path === root.path,
              );
        return folder === undefined
          ? vscode.Uri.file(file)
          : folder.uri.with({path: file});
      }
      /** The window's files under the address of `root`. */
      function filesUnder(root: WindowFolder | undefined): AuthoringFiles {
        return windowFiles(
          vscode.workspace.fs,
          {file: vscode.FileType.File, directory: vscode.FileType.Directory},
          file => addressIn(root, file),
        );
      }
      /** The wizard for a folder on the host of an SSH, WSL or tunnel window: its files, and no choice of location. */
      function addHostFiles(
        folder: string,
      ): ReturnType<typeof addConfiguration> {
        const hostFiles = filesUnder(
          windowFolders().find(each => each.scheme === 'vscode-remote'),
        );
        return addConfiguration(
          {
            ...continuation,
            wizard: wizardRunnerOf({
              ...withoutLocation(wizardPorts),
              files: hostFiles,
              stored: {...wizardPorts.stored, files: hostFiles},
            }),
            openPreview: file =>
              vscode.window.showTextDocument(
                addressIn(
                  windowFolders().find(each => each.scheme === 'vscode-remote'),
                  file,
                ),
                {preview: true},
              ),
            offerReopen: () => undefined,
          },
          folder,
          [],
        );
      }
      const authoringBase: Pick<
        ConfigureFeaturesPorts,
        | 'window'
        | 'filesOf'
        | 'hostFiles'
        | 'compare'
        | 'stored'
        | 'mirrored'
        | 'surfaces'
        | 'addFiles'
        | 'translate'
        | 'logger'
      > = {
        window: {
          folders: windowFolders,
          remoteName: () => vscode.env.remoteName,
        },
        filesOf: filesUnder,
        hostFiles: hostFiles(),
        compare: collate,
        stored: folder => storedCandidate(storedLookup, folder),
        mirrored: mirroredFor(served.logger),
        surfaces: {
          pick: (rows, placeholder, tooltip) =>
            configSurfaces.pick(rows, placeholder, tooltip),
          openPreview: (file, root) =>
            vscode.window.showTextDocument(addressIn(root, file), {
              preview: true,
            }),
          showModal: (detail, buttons) =>
            vscode.window.showInformationMessage(
              ...modalArguments('', detail),
              ...buttons,
            ),
          showError: (message, detail, items) =>
            configSurfaces.dialogs.showError(message, detail, items),
          revealLog: () => {
            configSurfaces.dialogs.revealLog();
          },
          inform: text => {
            void vscode.window.showInformationMessage(text);
          },
        },
        addFiles: () =>
          addFilesForFeatures({
            window: {
              folders: windowFolders,
              remoteName: () => vscode.env.remoteName,
              workspaceFile: () => {
                const file = vscode.workspace.workspaceFile;
                return file === undefined
                  ? undefined
                  : {scheme: file.scheme, fsPath: file.fsPath};
              },
            },
            informModal: text => reopenPorts.informModal(text),
            addConfiguration: (folder, roots) =>
              addConfiguration(continuation, folder, roots),
            addHostConfiguration: folder => addHostFiles(folder),
            readWorkspaceFile: file => reopenPorts.readWorkspaceFile(file),
            confirmModal: text => reopenPorts.confirmModal(text),
            translate,
            logger: served.logger,
          }),
        translate,
        logger: served.logger,
      };
      const addExtension = addExtensionCommandOf({
        ...authoringBase,
        edit: configurationEditPortsOf(),
        attached: () => windowTarget.attached(),
        ownConfigFile: () => windowTarget.ownConfigFile(),
        storage: context.globalStorageUri.fsPath,
        exists: file =>
          stat(file).then(
            () => true,
            () => false,
          ),
        uriOf: (file, root) => addressIn(root, file),
        reveal: uri =>
          vscode.window.showTextDocument(uri as vscode.Uri, {preview: false}),
        notify: message => {
          void vscode.window.showInformationMessage(message);
        },
        notifyError: message => {
          void vscode.window.showErrorMessage(message);
        },
      });
      const attachConfigCommands = attachConfigCommandsOf({
        remoteName: () => vscode.env.remoteName,
        attached: () => windowTarget.attached(),
        storage: context.globalStorageUri.fsPath,
        platform: process.platform,
        exists: file =>
          stat(file).then(
            () => true,
            () => false,
          ),
        filesIn: async folder =>
          (await readdir(folder, {withFileTypes: true}).catch(() => []))
            .filter(entry => entry.isFile())
            .map(entry => entry.name),
        createUnlessThere: async (file, text) => {
          await mkdir(path.dirname(file), {recursive: true});
          await writeFile(file, text, {flag: 'wx'}).catch((caught: unknown) => {
            if (!(
              caught instanceof Error &&
              'code' in caught &&
              caught.code === 'EEXIST'
            )) {
              throw caught;
            }
          });
        },
        reveal: file =>
          vscode.window.showTextDocument(vscode.Uri.file(file), {
            preview: true,
          }),
        held: () => windowTarget.held(),
        revealInContainer: file => {
          const [root] = vscode.workspace.workspaceFolders ?? [];
          return root === undefined
            ? Promise.resolve(undefined)
            : vscode.window.showTextDocument(root.uri.with({path: file}), {
                preview: true,
              });
        },
        openPicker: placeholder => quickPickerOf<ConfigPickItem>(placeholder),
        showModal: (detail, button) =>
          vscode.window.showInformationMessage(...modalArguments('', detail), {
            title: button,
            isCloseAffordance: true,
          }),
        openFolderFile: async () => {
          const folders = vscode.workspace.workspaceFolders ?? [];
          const [only] = folders;
          const workspace = isWorkspaceWindow(
            windowFolders(),
            vscode.workspace.workspaceFile,
          );
          if (
            only === undefined ||
            (!workspace &&
              (folders.length !== 1 ||
                (only.uri.scheme !== 'file' &&
                  only.uri.scheme !== 'vscode-remote')))
          ) {
            return undefined;
          }
          const root = only.uri;
          // The files of a workspace's roots are all of this machine; the folder of one window can be in a container.
          const local = workspace || root.scheme === 'file';
          const folder = root.scheme === 'file' ? root.fsPath : root.path;
          /** The address of `file`: a file of the folder's own file system, or one of this machine. */
          function addressOf(file: string): vscode.Uri {
            return !local && isUnder(folder, file)
              ? root.with({path: file})
              : vscode.Uri.file(file);
          }
          /** What opening a configuration reads and shows; `useTemplate` runs when there is none. */
          function filePorts(
            useTemplate: (target: string) => PromiseLike<unknown>,
          ) {
            return {
              files: configFilesOf(
                {
                  readDirectory: target =>
                    vscode.workspace.fs.readDirectory(addressOf(target)),
                  readFile: file =>
                    vscode.workspace.fs.readFile(addressOf(file)),
                  stat: target => vscode.workspace.fs.stat(addressOf(target)),
                },
                vscode.FileType,
              ),
              surfaces: {
                pick: (
                  rows: Parameters<typeof configSurfaces.pick>[0],
                  placeholder: string,
                  tooltip: string,
                  title?: string,
                ) => configSurfaces.pick(rows, placeholder, tooltip, title),
                // The editor's own open, which shows a file it cannot read in its cannot-open state, where showing the
                // text document would fail with nothing on screen.
                openPreview: (file: string) =>
                  Promise.resolve(
                    vscode.commands.executeCommand(
                      'vscode.open',
                      addressOf(file),
                      {
                        preview: true,
                      },
                    ),
                  ).then(() => undefined),
              },
              compare: collate,
              stored: (target: string) => storedCandidate(storedLookup, target),
              mirrored: local
                ? mirroredFor(served.logger)
                : () => Promise.resolve([]),
              useTemplate,
              translate,
              logger: served.logger,
            };
          }
          if (workspace) {
            return openWorkspaceConfiguration(
              {
                holdsConfiguration: async index => {
                  const virtual = folders[index];
                  return virtual === undefined
                    ? false
                    : vscode.workspace.fs
                        .stat(
                          virtual.uri.with({
                            path: path.posix.join(
                              virtual.uri.path,
                              '.devcontainer/devcontainer.json',
                            ),
                          }),
                        )
                        .then(
                          stat => stat.type === vscode.FileType.File,
                          () => false,
                        );
                },
                informModal: text => reopenPorts.informModal(text),
                readWorkspaceFile: file => reopenPorts.readWorkspaceFile(file),
                confirmModal: text => reopenPorts.confirmModal(text),
                openRoots: (target, roots, whenNone) =>
                  openConfigurationFile(
                    filePorts(() => whenNone()),
                    target,
                    roots,
                  ),
                wizard: (target, roots) =>
                  addConfiguration(continuation, target, roots),
                translate,
              },
              windowFolders(),
              vscode.workspace.workspaceFile,
            );
          }
          return openConfigurationFile(
            filePorts(target =>
              root.scheme === 'vscode-remote'
                ? addHostFiles(target)
                : addConfiguration(continuation, target, windowRoots()),
            ),
            folder,
          );
        },
        compare: collate,
        translate,
        logger: served.logger,
      });
      const configureFeatures = configureFeaturesOf({
        ...authoringBase,
        features: featuresRunOf({
          catalogue: wizardPorts.catalogue,
          quick: {...wizardPorts.options, translate},
          showError: (message, detail) =>
            vscode.window.showErrorMessage(...modalArguments(message, detail)),
          openPreview: (file, root) =>
            vscode.window.showTextDocument(addressIn(root, file), {
              preview: true,
              selection: new vscode.Range(0, 0, 0, 0),
            }),
          versionCheck: versionCheckOf({
            outdated: (target, cancellation) =>
              bridge.outdated(target, cancellation),
            scratch: async text => {
              const folder = await mkdtemp(
                path.join(os.tmpdir(), 'remote-containers-versions-'),
              );
              await mkdir(path.join(folder, '.devcontainer'));
              const file = path.join(
                folder,
                '.devcontainer',
                'devcontainer.json',
              );
              await writeFile(file, text);
              return {folder, file};
            },
            discard: folder => rm(folder, {recursive: true, force: true}),
            logger: served.logger,
          }),
          translate,
          logger: served.logger,
        }),
      });
      const kubernetes = k8sAttachCommandsOf({
        warning: () => attachWarningAsked(context.globalState),
        listPods: kubectl.listPods,
        currentContext: kubectl.currentContext,
        showProgress: async (title, task) =>
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title,
              cancellable: true,
            },
            (reporter, token) => {
              const cancellation = new AbortController();
              token.onCancellationRequested(() => {
                cancellation.abort();
              });
              return task(cancellation.signal);
            },
          ),
        openPicker: placeholder => k8sPickerOf(placeholder),
        showError: (message, detail, button) =>
          vscode.window.showErrorMessage(...modalArguments(message, detail), {
            title: button,
            isCloseAffordance: true,
          }),
        showInformation: (detail, buttons) =>
          modalShown('info', '', detail, buttons),
        revealLog: () => {
          logTerminal.reveal();
        },
        attach: k8sWindowOpenerOf({
          ...newWindowPorts(context, recordPickForNewWindow),
          translate,
          logger: served.logger,
        }),
        translate,
        logger: served.logger,
      });
      const appleAttach = appleAttachCommandOf({
        warning: () => attachWarningAsked(context.globalState),
        platform: process.platform,
        findProgram: () =>
          appleProgramIn(
            appleSearchFolders(process.env.PATH, path.delimiter),
            isExecutableFile,
          ),
        list: (program, cancellation) =>
          appleListingOf(nodeEngineHost(program), cancellation),
        pick: async (placeholder, items) => {
          const picker = quickPickerOf<ApplePickItem>(placeholder);
          picker.fill(items);
          return (await picker.chosen)?.value;
        },
        showError: async (message, detail, buttons) =>
          (
            await vscode.window.showErrorMessage(
              ...modalArguments(message, detail === '' ? undefined : detail),
              ...closingFirst(buttons),
            )
          )?.title,
        showInformation: async (detail, buttons) =>
          (
            await vscode.window.showInformationMessage(
              ...modalArguments('', detail),
              ...closingFirst(buttons),
            )
          )?.title,
        revealLog: () => {
          logTerminal.reveal();
        },
        attach: appleWindowOpenerOf({
          ...newWindowPorts(context, recordPickForNewWindow),
          logger: served.logger,
        }),
        translate,
        logger: served.logger,
      });
      /** Attaches to the container of a entry of the view, in a new window or the window that runs the command. */
      async function attachFromRow(
        argument: unknown,
        target: AttachWindow,
      ): Promise<void> {
        const entry = containerRowOf(argument);
        // Called from the toolbar of the Details view, which hands no row: the container the view shows is the one.
        const source: AttachRow | undefined =
          entry === undefined
            ? await shownAttachSource()
            : {
                image: entry.label,
                name: entry.description,
                containerId: entry.id,
                state: entry.viewItem.split(' ').includes('running')
                  ? 'running'
                  : 'stopped',
              };
        if (source === undefined) {
          return;
        }
        await attachToContainerRow(
          {
            ...attachPorts(),
            startContainer: containerId =>
              rowActions?.started({
                id: containerId,
                label: source.image,
                viewItem: 'container',
              }) ?? Promise.resolve(false),
          },
          source,
          target,
        );
      }
      /** The container the Details view shows, read from the engine of the window; none when it shows none. */
      async function shownAttachSource(): Promise<AttachRow | undefined> {
        const containerId = detailsView?.shownContainerId();
        const engine = attachPorts().engine();
        return containerId === undefined || engine === undefined
          ? undefined
          : attachSourceOf(engine, containerId, new AbortController().signal);
      }
      /** Opens a folder of the history in its attached container: Attach, with that folder. */
      async function attachRecordedFolder(
        recorded: RecordedFolder,
        target: AttachWindow,
      ): Promise<void> {
        await attachToContainerRow(
          {
            ...attachPorts(),
            startContainer: containerId =>
              rowActions?.started({
                id: containerId,
                label: recorded.image,
                viewItem: 'container',
              }) ?? Promise.resolve(false),
          },
          {
            image: recorded.image,
            name: recorded.containerName,
            containerId: recorded.containerId,
            state: recorded.state,
          },
          target,
          recorded.folder,
        );
      }
      /** Records a pick in the profile, and leaves it for the window that opens for it, which may read the profile first. */
      async function recordPickForNewWindow(key: string): Promise<void> {
        await recordAttachPick(context.globalState, key);
        await leaveAttachPickLogged(attachPickHandoffs, key, served.logger);
      }
      /** Removes a folder from the history of its attached container, without asking. */
      async function removeRecentFolder(argument: unknown): Promise<void> {
        const recorded = recordedFolderOf(argument);
        if (recorded === undefined) {
          return;
        }
        await updateStoredHistory(context.globalState, history =>
          withFolderRemoved(history, recorded.containerName, recorded.folder),
        );
        await targetsView?.changed();
      }
      /** The ports of an attach: the engine and the editor of this window. */
      function attachPorts(): AttachPorts {
        return {
          warning: () => attachWarningAsked(context.globalState),
          recordPick: key => recordPickForNewWindow(key),
          remoteName: () => vscode.env.remoteName,
          hostRoute,
          routed: route => ({
            engine: () => {
              const executable = executableOf(
                route.ports.settings.dockerPath(),
                undefined,
                route.ports.platformOf(undefined),
              );
              return executable.kind === 'spawn'
                ? withEnvironment(
                    route.host.engineFor(executable.file),
                    () => sshHosts?.engineSettings() ?? {},
                  )
                : undefined;
            },
            checks: async cancellation =>
              (await route.ports.engine.firstCheck(
                undefined,
                route.ports.dialogs,
                cancellation,
              )) === 'proceed'
                ? 'passed'
                : 'stopped',
          }),
          engine: () =>
            engineOfWindow(
              windowEnginePortsOf(served.preflightIn('command')),
              undefined,
            ),
          checks: (cancellation, started) =>
            firstCheckEnd(
              served.preflightIn('command'),
              engineBaseOf({
                folder: firstFolder(),
                trusted: vscode.workspace.isTrusted,
              }),
              cancellation,
              started,
            ),
          openPicker: () => attachPickerOf(translate),
          showModal: (message, detail, button) =>
            vscode.window.showErrorMessage(...modalArguments(message, detail), {
              title: button,
              isCloseAffordance: true,
            }),
          showError: text => {
            void vscode.window.showErrorMessage(text);
          },
          configFiles: (image, name) =>
            attachConfigFilesOf(context.globalStorageUri.fsPath, image, name),
          exists: file =>
            stat(file).then(
              () => true,
              () => false,
            ),
          readText: file => readFile(file, 'utf8'),
          pinnedEngine: () => windowPinnedEngine(),
          wslRoot: () => wslRootOf(vscode.env.remoteAuthority),
          registerLabel: (decoded, suffix) => {
            context.subscriptions.push(
              registerAuthorityLabel(vscode.workspace, decoded, suffix),
            );
          },
          openWindow: (authority, folder, target) =>
            openRemote(
              {
                executeCommand: (command, ...parameters) =>
                  vscode.commands.executeCommand(command, ...parameters),
                addressOf: parts => vscode.Uri.from(parts),
              },
              authority,
              {
                ...(folder === undefined ? {} : {path: folder}),
                pathKind: 'folder',
                target,
              },
            ),
          translate,
          logger: served.logger,
          cancellation: new AbortController().signal,
        };
      }

      return {
        ...helpHandlersOf({
          openExternal: address =>
            vscode.env.openExternal(vscode.Uri.parse(address)),
          executeCommand: (command, ...commandArguments) =>
            vscode.commands.executeCommand(command, ...commandArguments),
          extensionId: context.extension.id,
          logger: served.logger,
          translate,
        }),
        reopenInContainer: {execute: reopenHandler()},
        reopenInContainerFromRemoteIndicator: {
          execute: () =>
            withFailureShown(reopenHandler(), vscode.window.showErrorMessage),
        },
        reopenLocally: {execute: reopenOrigin.reopenLocally},
        reopenInSSH: {execute: reopenOrigin.reopenInSSH},
        reopenInWSL: {execute: reopenOrigin.reopenInWSL},
        reopenInTunnel: {execute: reopenOrigin.reopenInTunnel},
        openFolder: {execute: openFolder},
        openWorkspace: {execute: openWorkspace},
        switchContainer: {execute: switchContainerHandler},
        addExtensionToConfig: {
          execute: async (extension?: unknown) => {
            const extensionId = extensionIdOf(extension);
            if (extensionId === undefined) {
              served.logger.info('Add to devcontainer.json got no extension');
              return;
            }
            await addExtension(extensionId);
          },
        },
        testConnection: {execute: () => testConnection?.()},
        openAttachConfigByNameFile: {
          execute: async () => {
            await attachConfigCommands.openNamed();
          },
        },
        openAttachDevContainerFile: {
          execute: async () => {
            await attachConfigCommands.openPicked();
          },
        },
        openDevContainerFile: {
          execute: async () => {
            await attachConfigCommands.openApplicable();
          },
        },
        configureContainerFeatures: {
          execute: async () => {
            await configureFeatures();
          },
        },
        createDevContainerFile: {
          execute: createDevContainerFile({
            ...continuation,
            window: {
              folders: windowFolders,
              remoteName: () => vscode.env.remoteName,
              workspaceFile: () => vscode.workspace.workspaceFile,
            },
            showModal: (message, buttons) =>
              vscode.window.showInformationMessage(
                ...modalArguments('', message),
                ...buttons,
              ),
            informModal: text => reopenPorts.informModal(text),
            readWorkspaceFile: file => reopenPorts.readWorkspaceFile(file),
            confirmModal: text => reopenPorts.confirmModal(text),
            openFolder: () =>
              vscode.commands.executeCommand(
                'workbench.action.files.openFolder',
              ),
            translate,
          }),
        },
        settings: {
          execute: openOwnSettings(
            (command, ...parameters) =>
              vscode.commands.executeCommand(command, ...parameters),
            context.extension.id,
          ),
        },
        openInformationAboutMountPerformance: {
          execute: async () => {
            await vscode.env.openExternal(
              vscode.Uri.parse(MOUNT_PERFORMANCE_PAGE),
            );
          },
        },
        attachToRunningContainer: {
          execute: () => attachToRunningContainer(attachPorts()),
        },
        attachToContainerInCurrentWindow: {
          execute: argument => attachFromRow(argument, 'current'),
        },
        attachToContainerInNewWindow: {
          execute: argument => attachFromRow(argument, 'new'),
        },
        removeRecentFolder: {
          execute: argument => removeRecentFolder(argument),
        },
        attachToK8sContainer: {execute: () => kubernetes.fromPalette()},
        attachToAppleContainer: {execute: () => appleAttach()},
        installUserCLI: {execute: () => installUserCli()},
        attachToK8sContainerFromViewlet: {
          execute: (argument?: unknown) => kubernetes.fromViewlet(argument),
        },
        openRepositoryFromRemoteHubWithEditSession: dormantCommand,
        openRepositoryFromGitWithEditSession: dormantCommand,
        rebuildAndReopenInContainer: {
          execute: reopenHandler({buildNoCache: false}),
        },
        rebuildNoCacheAndReopenInContainer: {
          execute: reopenHandler({buildNoCache: true}),
        },
        rebuildContainer: {execute: rebuildHandler(false)},
        rebuildContainerNoCache: {execute: rebuildHandler(true)},
        explorerTargetsRefresh: {execute: () => targetsView?.refresh()},
        explorerVolumesRefresh: {execute: () => volumesView?.refresh()},
        removeVolume: {execute: argument => removeVolume?.(argument)},
        explorerDetailsRefresh: {execute: () => detailsView?.refresh()},
        startContainer: {execute: argument => rowActions?.start(argument)},
        stopContainer: {execute: argument => rowActions?.stop(argument)},
        removeContainer: {execute: argument => rowActions?.remove(argument)},
        cleanUpDevContainers: {execute: () => cleanUp?.devContainers()},
        pruneVolumes: {execute: () => cleanUp?.volumes()},
        inspectVolume: {execute: () => exploreVolume()},
        inspectVolumeFromViewlet: {
          execute: argument => exploreVolume(viewletVolumeNameOf(argument)),
        },
        attachToRunningContainerFromViewlet: {
          execute: argument => {
            const containerId = viewletContainerIdOf(argument);
            return containerId === undefined
              ? attachToRunningContainer(attachPorts())
              : attachToViewletContainer(attachPorts(), containerId);
          },
        },
        installDocker: {execute: () => installDockerCommand()},
        installDockerInWSL: {execute: () => installDockerInWSLCommand()},
        trySample: {execute: () => trySampleCommand()},
        inspectInBasicDevContainer: {
          execute: argument => exploreRow(argument),
        },
        showDetails: {
          execute: async argument => {
            const target = containerRowOf(argument);
            if (target !== undefined) {
              await detailsView?.showContainer(target.id, target.label);
            }
          },
        },
        inspectDockerResource: {execute: argument => inspectRow?.(argument)},
        showContainerLog: {execute: argument => showContainerLog?.(argument)},
        revealLogTerminal: {
          execute: () => {
            logTerminal.reveal();
          },
        },
        openLogFile: {execute: () => openLogFile(logCommandPorts)},
        openLastLogFile: {execute: () => openLastLogFile(logCommandPorts)},
        openFolderInContainerInCurrentWindow: {
          execute: argument => {
            const recorded = recordedFolderOf(argument);
            return recorded === undefined || recorded.devContainer
              ? rowOpen.current(argument)
              : attachRecordedFolder(recorded, 'current');
          },
        },
        openFolderInContainerInNewWindow: {
          execute: argument => {
            const recorded = recordedFolderOf(argument);
            return recorded === undefined || recorded.devContainer
              ? rowOpen.inNewWindow(argument)
              : attachRecordedFolder(recorded, 'new');
          },
        },
        openRepositoryInUniqueVolume: cloneCommand(),
        openPullRequestInVolume: pullRequestCommand(),
        openRepositoryInVolume: namedCloneCommand(),
        cloneInVolume: cloneInVolumeCommand(),
        createDevContainer: newDevContainerCommand(),
        showReopenInContainerNotificationReset: {
          execute: () =>
            resetReopenNotification(context.globalState, Date.now()),
        },
        showRecoveryContainerNotificationReset: {
          execute: () => resetRecoveryNotice(context.globalState),
        },
      };
    },
  });
  if (result.kind === 'serving') {
    const {served} = result;
    const logger = served.logger;
    const editTaken = openPendingEdit({
      handoffs: pendingEditHandoffs,
      remoteName: () => vscode.env.remoteName,
      folders: windowFolders,
      open: (file, authority) =>
        vscode.commands.executeCommand(
          'vscode.open',
          authority === undefined
            ? vscode.Uri.file(file)
            : vscode.Uri.from({
                scheme: 'vscode-remote',
                authority,
                path: file,
              }),
        ),
      openLog: openLogBeside,
      exists: localFileExists,
      logger,
    });
    const host = identifierHost(vscode, manifest);
    void moveInstallIfLocal({
      userValue: key =>
        vscode.workspace.getConfiguration().inspect(key)?.globalValue,
      writeUserValue: (key, value) =>
        vscode.workspace
          .getConfiguration()
          .update(key, value, vscode.ConfigurationTarget.Global),
      logger,
    });
    const scheduler = {setTimer: nodeTimer};
    const clock = {
      now: Date.now,
      wait: (milliseconds: number) =>
        new Promise<void>(resolve => {
          setTimeout(resolve, milliseconds);
        }),
    };
    const download = downloadPortOf((address, init) => fetch(address, init));
    const acceptances = acceptanceStoreOf(context.globalState);
    const modal = licenceModalOf(
      {
        showModal: (message, detail, buttons) =>
          vscode.window.showWarningMessage(
            ...modalArguments(message, detail),
            ...buttons,
          ),
      },
      translate,
      {
        displayName: manifest.displayName,
        applicationName: profile.applicationName,
      },
    );
    const shutdownHelper = nodeClientEnvironment(
      process.execPath,
      SHUTDOWN_CLIENT_WAITS,
      process.platform,
    );
    const gate = {
      picks: {
        includes: (key: string) => pickedOrHandedOver(key),
        record: (key: string) => recordAttachPick(context.globalState, key),
      },
      confirm: () =>
        attachWarningConfirmed(attachWarningPortsOf(context.globalState)),
    };
    /** The settings of the server's download, as the user wrote them. */
    function serverDownloadSettingsOf(): {
      serverDownloadBaseUrl: OverrideValue | undefined;
      serverDownloadFolder: unknown;
      serverDownloadRedirectHosts: unknown;
    } {
      const written = effectiveSetting(settings.serverDownloadBaseUrl);
      return {
        serverDownloadBaseUrl:
          typeof written === 'string' && written !== ''
            ? {value: written, layer: 'defaultProfileUser'}
            : undefined,
        serverDownloadFolder: effectiveSetting(settings.serverDownloadFolder),
        serverDownloadRedirectHosts: effectiveSetting(
          settings.serverDownloadRedirectHosts,
        ),
      };
    }

    let cacheFolder: string | undefined;
    /** The cache folder when no setting names one, chosen at the first use and kept for the window. */
    function defaultCacheFolder(): string {
      cacheFolder ??= defaultCacheFolderOf({
        platform: process.platform,
        temporaryFolder: os.tmpdir(),
        userId: process.getuid?.(),
        files: NODE_CACHE_FOLDER_FILES,
        logger,
      });
      return cacheFolder;
    }

    /** What a window needs to place the dev container CLI on a remote host: its place, its packaged copy, the extension's version and a token. */
    function cliPlacementPorts() {
      return {
        place: (request: PlaceRequest) =>
          placeCli(
            serverStepDependenciesOf(serverDownloadSettingsOf()),
            request,
          ),
        clientCli: () =>
          packagedClientCli(context.extensionPath, file =>
            readFile(file, 'utf8'),
          ),
        version: manifest.version,
        newToken: () => randomBytes(8).toString('hex'),
      };
    }

    /** What the server's steps need, with the download settings `serverSettings` of the connect. */
    function serverStepDependenciesOf(serverSettings: {
      serverDownloadBaseUrl: OverrideValue | undefined;
      serverDownloadFolder: unknown;
      serverDownloadRedirectHosts: unknown;
    }): ServerStepDependencies {
      return {
        profile,
        override: serverSettings.serverDownloadBaseUrl,
        downloadFolder: serverSettings.serverDownloadFolder,
        redirectHosts: serverSettings.serverDownloadRedirectHosts,
        temporaryFolder: os.tmpdir(),
        defaultCacheFolder,
        ownFile: nodeOwnFile(process.platform, process.getuid?.()),
        archiveHashes: keptArchiveHashesOf(
          context.globalState,
          'remote-oss.remote-containers.keptArchiveHashes',
        ),
        store: acceptances,
        modal,
        download,
        credentials: nodeCredentialsPort({
          environment: process.env,
          platform: process.platform,
          homeFolder: os.homedir(),
        }),
        files: nodeClientFiles,
        clock,
        newTemporaryToken: () =>
          `${String(process.pid)}-${randomBytes(6).toString('hex')}`,
        // The editor's fetch, so that its proxy settings apply as for the server's download.
        queryGallery: async (address, query, cancellation) => {
          try {
            const response = await fetch(address, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json;api-version=3.0-preview.1',
              },
              body: JSON.stringify(query),
              signal: cancellation,
            });
            return response.ok ? await response.json() : undefined;
          } catch {
            return undefined;
          }
        },
        readText: async file => {
          try {
            return await readFile(file, 'utf8');
          } catch {
            return undefined;
          }
        },
        logger,
        translate,
      };
    }
    /** The WSL side of the connector on Windows: a command's engine and CLI in the distro its settings or window choose. */
    function wslHostsOf(): WslConnectDependencies {
      const runner = createWslRunner({
        spawner: localSpawner,
        files: localFiles,
        session: localSession(process.env),
      });
      return wslConnectDependenciesOf({
        runner,
        mapper: createPathMapper(runner),
        engineSettings: () =>
          engineEnvironment({...engineSources(), processEnvironment: {}}),
        settings: () => {
          const configuration = vscode.workspace.getConfiguration();
          const distro = configuration.get(settings.executeInWSLDistro.id);
          return {
            executeInWSL: configuration.get(settings.executeInWSL.id) === true,
            executeInWSLDistro: typeof distro === 'string' ? distro : '',
          };
        },
        ...cliPlacementPorts(),
        readText: file => readFile(file, 'utf8'),
        logger,
      });
    }

    /** The SSH side of the connector: a window nested in an SSH window runs its engine and CLI on the SSH host. */
    function sshHostsOf(): SshConnectDependencies {
      const ports: SshConnectPorts = {
        ...cliPlacementPorts(),
        installSetting: () =>
          vscode.workspace
            .getConfiguration('remote.SSH')
            .get('serverInstallPath'),
        leases: new WeakMap(),
        acquireHelper: acquire,
        newNonce: () => randomBytes(16).toString('hex'),
        logger,
      };
      return {
        hostOf: (server, outer) => sshHostOf(ports, server, outer),
        engineSettings: () =>
          engineEnvironment({...engineSources(), processEnvironment: {}}),
      };
    }

    sshHosts = sshHostsOf();
    wslHosts = process.platform === 'win32' ? wslHostsOf() : undefined;
    const connector = containerConnectorOf({
      sshHosts,
      ...(wslHosts === undefined ? {} : {wslHosts}),
      pods: {...gate, kubectl: kubectl.engine},
      apple: {
        ...gate,
        container: appleEngineHostOf(
          () =>
            appleProgramIn(
              appleSearchFolders(process.env.PATH, path.delimiter),
              isExecutableFile,
            ),
          nodeEngineHost,
        ),
      },
      attached: {
        ...gate,
        record: idRecordOf(context.globalState),
        configFileOf: container =>
          applicableConfigOf(
            attachConfigFilesOf(
              context.globalStorageUri.fsPath,
              container.image,
              container.name,
            ),
            file =>
              stat(file).then(
                () => true,
                () => false,
              ),
          ),
        readConfig: file => readFile(file, 'utf8').catch(() => undefined),
        withCopyOf: text => lifecycleRun =>
          withRunCopy(
            nodeRunCopyPorts(
              path.join(context.globalStorageUri.fsPath, 'attach-runs'),
              logger,
            ),
            text,
            lifecycleRun,
          ),
      },
      shutdown: createWindowLease({
        acquire: () =>
          acquire(
            shutdownHelper,
            shutdownHelperRequest(
              {
                extensionFolder: context.extensionUri.fsPath,
                storageFolder: context.globalStorageUri.fsPath,
              },
              new AbortController().signal,
            ),
          ),
        helperLog: helperLogFileOf(context.globalStorageUri.fsPath),
        logger,
      }),
      newConnectionId: randomUUID,
      engineFor: nodeEngineHost,
      cliFor: environment => bridgeFor(environment, logger),
      volumes: {
        bootstrapSettings: () => {
          return bootstrapSettingsOf({
            image: effectiveSetting(settings.bootstrapImage),
            pull: effectiveSetting(settings.bootstrapImagePull),
            socketPath: effectiveSetting(settings.dockerSocketPath),
          });
        },
        exploreDefinition: image =>
          ensureExploreDefinition(
            {
              storageFolder: context.globalStorageUri.fsPath,
              join: (...parts) => path.join(...parts),
              exists: file =>
                stat(file).then(
                  () => true,
                  () => false,
                ),
              write: async (file, text) => {
                await mkdir(path.dirname(file), {recursive: true});
                await writeFile(file, text);
              },
            },
            image,
          ),
        buildContext: () => writeBuildContext(contextSources(), os.tmpdir()),
        contextSources,
        rewriteFor: (environment, workspace) =>
          volumeRewriteOf(environment, workspace, logger),
        typed: payload =>
          typedSourceRecorded(context.globalState, payload, Date.now()),
        clearTyped: payload =>
          clearTypedSource(context.globalState, payload, Date.now()),
        template: payload =>
          templateVolumeRecorded(context.globalState, payload, Date.now()),
        clearTemplate: payload =>
          clearTemplateVolume(context.globalState, payload, Date.now()),
        fileUriText: posixPath => vscode.Uri.file(posixPath).toString(),
        bootstrapCli: (channel, nodeFound, cancellation) =>
          bootstrapCliOf(
            {
              place: request =>
                placeCli(
                  serverStepDependenciesOf(serverDownloadSettingsOf()),
                  request,
                ),
              placeFiles: (request, folders) =>
                placeCliFiles(logger, request, folders),
              clientCli: () =>
                packagedClientCli(context.extensionPath, file =>
                  readFile(file, 'utf8'),
                ),
              version: manifest.version,
              newToken: () => randomBytes(8).toString('hex'),
              nodeCheckMilliseconds: NODE_CHECK_MILLISECONDS,
              logger,
            },
            {
              channel,
              nodeFound,
              cancellation,
            },
          ),
        bootstrapBridge: (
          bootstrap,
          placedCli,
          workspace,
          environment,
          engine,
        ) => {
          const steps = {
            engine: engine.host,
            options: {cancellation: new AbortController().signal},
          };
          return cliBridgeOf(
            containerCliHost(
              engine.dockerPath,
              bootstrap,
              placedCli,
              environment,
              engine.ports ?? systemCliPorts,
            ),
            bootstrapFilesOf(steps, bootstrap),
            bootstrapOverrideStoreOf(steps, bootstrap),
            environment,
            logger,
            volumeRewriteOf(environment, workspace, logger),
            POSIX_DELIMITER,
          );
        },
        hostBridge: (configText, workspace, environment) =>
          bridgeFor(environment, logger, {
            configText,
            rewrite: volumeRewriteOf(environment, workspace, logger),
          }),
        standIn: async () => {
          const folder = await mkdtemp(
            path.join(os.tmpdir(), 'remote-containers-stand-in-'),
          );
          return {
            folder,
            dispose: () => rm(folder, {recursive: true, force: true}),
          };
        },
        consent: async repositoryPath => {
          return resolveConsented(cloneTrustPorts(), repositoryPath);
        },
        copyConfiguration: (bootstrap, external, engine) =>
          copiedExternal(
            {
              filesUnder: hostFilesUnder,
              place: (file, localFile, executable) =>
                bootstrapPlace(
                  {
                    engine: engine.host,
                    options: {cancellation: new AbortController().signal},
                  },
                  bootstrap,
                  file,
                  localFile,
                  executable,
                ),
            },
            external,
          ),
        addConfiguration: async (bootstrap, folder, engine) => {
          const files = routedFiles(
            hostFiles(),
            bootstrapAuthoringFiles(
              {
                engine: engine.host,
                options: {cancellation: new AbortController().signal},
              },
              bootstrap,
            ),
            folder,
          );
          const runWizard = wizardRunnerOf(
            withoutLocation(wizardPortsOf(logger, files)),
          );
          const added = await configurationAdded({
            runWizard: () => runWizard(folder, []),
            mustSelect: async () => {
              const select = cloneText('selectConfiguration', translate);
              const answer = await vscode.window.showErrorMessage(
                ...modalArguments(cloneText('S414', translate), undefined),
                {title: select},
                {
                  title: cloneText('cancel', translate),
                  isCloseAffordance: true,
                },
              );
              return answer?.title === select;
            },
          });
          return added;
        },
        recoveryPicked: volumeName =>
          recoveryPicked(context.globalState, volumeName),
        recoveryConfigFile: volumeName =>
          recoveryConfigFileOf(
            context.globalStorageUri.fsPath,
            manifest.version,
            volumeName,
          ),
        recoveryImageTag: async () =>
          recoveryImageTag(
            manifest.version,
            context.globalStorageUri.fsPath,
            await readFile(contextSources().dockerfile, 'utf8'),
          ),
        writeRecoveryFile: async (file, text) => {
          await mkdir(path.dirname(file), {recursive: true});
          const written = `${file}.${randomUUID()}.tmp`;
          await writeFile(written, text, {flag: 'wx'});
          await rename(written, file);
        },
        externalConfiguration: externalConfigurationFor,
        deepenStallMilliseconds: 120_000,
        showShallow: () => {
          const showLog = ownText('historyShowLog', [], translate);
          void (async () => {
            const chosen = await vscode.window.showWarningMessage(
              ownText('historyNotFetched', [], translate),
              showLog,
            );
            if (chosen === showLog) {
              logTerminal.reveal();
            }
          })();
        },
      },
      lifecycleFor: (engine, bridge, presenter, backgroundStage) =>
        containerLifecycleOf({
          engine,
          // eslint-disable-next-line id-length -- the lifecycle's dependency is named cli
          cli: bridge,
          logger,
          presenter,
          clock: Date.now,
          userDataFolder: path.join(context.globalStorageUri.fsPath, 'data'),
          ...(backgroundStage === undefined
            ? {
                compose: composeResolverOf({
                  route: (base, cancellation) =>
                    composeRouteOf(
                      {
                        docker: engine,
                        engineFor: nodeEngineHost,
                        platform: programPlatformOf(base),
                        composePath: () =>
                          effectiveSetting(settings.dockerComposePath),
                        base: engineBaseOf({
                          folder: base,
                          trusted: vscode.workspace.isTrusted,
                        }),
                        logger: logger.child('compose'),
                      },
                      cancellation,
                    ),
                  runVia: (route, argv, options) =>
                    route.kind === 'plugin'
                      ? engine.run(
                          ['compose', ...argv],
                          {kind: 'none'},
                          options,
                        )
                      : nodeEngineHost(
                          route.file,
                          undefined,
                          spawnPlacement(),
                        ).run(argv, {kind: 'none'}, options),
                  readText: file => readFile(file, 'utf8'),
                  environment: process.env,
                  logger: logger.child('compose'),
                }),
              }
            : {backgroundStage}),
        }),
      lifecyclePresenter: lifecyclePresenterOf(
        terminalPortOf(),
        statusProgressPortOf(),
        translate,
      ),
      settings: () => {
        const configuration = vscode.workspace.getConfiguration();
        return {
          dockerPath: effectiveSetting(settings.dockerPath),
          ...serverDownloadSettingsOf(),
          cacheVolume: () =>
            cacheVolumeOf(effectiveSetting(settings.cacheVolume)),
          workspaceMountConsistency: effectiveSetting(
            settings.workspaceMountConsistency,
          ),
          gpuAvailability: effectiveSetting(settings.gpuAvailability),
          mountGitWorktreeCommonDir: effectiveSetting(
            settings.experimentalMountGitWorktreeCommonDir,
          ),
          defaultFeatures: effectiveSetting(settings.defaultFeatures),
          lockfile: effectiveSetting(settings.lockfile),
          defaultExtensions: effectiveSetting(settings.defaultExtensions),
          personalization: {
            copyGitConfig: configuration.inspect(settings.copyGitConfig.id)
              ?.globalValue,
            deprecatedCopyGitConfig: configuration.inspect(
              settings.copyGitConfig.legacyId,
            )?.globalValue,
            dockerCredentialHelper: configuration.inspect(
              settings.dockerCredentialHelper.id,
            )?.globalValue,
            gitCredentialHelperConfigLocation: configuration.inspect(
              settings.gitCredentialHelperConfigLocation.id,
            )?.globalValue,
            deprecatedGitCredentialHelperConfigLocation: configuration.inspect(
              settings.gitCredentialHelperConfigLocation.legacyId,
            )?.globalValue,
            dotfilesRepository: userSetting(settings.repository),
            dotfilesInstallCommand: userSetting(settings.installCommand),
            dotfilesTargetPath: userSetting(settings.targetPath),
          },
        };
      },
      discoverConfigurations: folder =>
        discoverConfigurations(folder, configFiles, collate),
      noEngineProgram: noEngineProgramOf(context.globalStorageUri.fsPath),
      clientPlatform: process.platform,
      windowRoot: () =>
        vscode.workspace.workspaceFolders?.find(
          folder =>
            folder.uri.scheme === 'vscode-remote' &&
            folder.uri.authority === vscode.env.remoteAuthority,
        )?.uri.path,
      readHostText: async file => {
        try {
          return new TextDecoder().decode(
            await vscode.workspace.fs.readFile(vscode.Uri.file(file)),
          );
        } catch {
          return undefined;
        }
      },
      pathExists: async place => {
        try {
          await vscode.workspace.fs.stat(vscode.Uri.file(place));
          return true;
        } catch {
          return false;
        }
      },
      preflight: served.preflightIn('command'),
      agentRelay: () => ({
        kind: agentRelayKind({
          logger: served.logger,
          platform: process.platform,
          environment: process.env,
          connect: (path, cancellation) =>
            connectToDisplay({kind: 'unix', path}, cancellation),
        }),
        hostAgentPath: hostAgentPath(process.env, process.platform),
      }),
      displayMounts: engineLocal => {
        const mount = waylandMountOf({
          environment: process.env,
          enabled: mountWaylandSocketOf(
            vscode.workspace
              .getConfiguration()
              .inspect(settings.mountWaylandSocket.id)?.globalValue,
          ),
          engineSeesHostPaths: engineLocal && process.platform !== 'win32',
          isSocket: file => {
            try {
              return statSync(file).isSocket();
            } catch {
              return false;
            }
          },
          randomName: () => randomUUID(),
        });
        return mount === undefined ? [] : [mount];
      },
      relayKinds: async (containerEnv, cancellation) => {
        const client = await clientDisplayOf(
          {
            platform: process.platform,
            environment: process.env,
            runner: createWslRunner({
              spawner: localSpawner,
              files: localFiles,
              session: localSession(process.env),
            }),
            setTimer: nodeTimer,
            log: message => {
              served.logger.warn(message);
            },
            connectLocal: connectToDisplay,
          },
          cancellation,
        );
        return [
          ...harnessRelayKindsOf(process.env),
          ...displayKindsOf({
            display: client.display,
            containerEnv,
            ports: {
              connect: (target, signal) => client.connect(target, signal),
              unreachable: display => {
                void vscode.window.showInformationMessage(
                  displayText('S097', translate, [
                    displayText('x11Display', translate),
                    displayText(
                      client.hostKind === 'WSL' ? 'wslHost' : 'localHost',
                      translate,
                    ),
                    display,
                  ]),
                  displayText('S122', translate),
                );
              },
            },
          }),
        ];
      },
      credentialRelayKind: () =>
        credentialRelayKind({
          logger: served.logger,
          runCredential: (operation, input, cancellation) =>
            runHostGitCredential(operation, input, cancellation, {
              home: os.homedir(),
              environment: process.env,
            }),
          runDockerCredential: (operation, input, cancellation) =>
            answerDockerCredential(
              {
                readConfiguration: () =>
                  readHostDockerConfiguration(dockerHome()),
                runHelper: (
                  name,
                  helperOperation,
                  request,
                  helperCancellation,
                ) =>
                  runHostDockerHelper(
                    {name, operation: helperOperation, input: request},
                    helperCancellation,
                    {home: os.homedir(), environment: process.env},
                  ),
                helperFound: name =>
                  hostDockerHelperFound(name, {
                    home: os.homedir(),
                    environment: process.env,
                  }),
              },
              operation,
              input,
              cancellation,
            ),
        }),
      hostKnownHosts: () => readHostKnownHosts(os.homedir()),
      randomName: () => randomBytes(8).toString('hex'),
      randomUuid: () => randomUUID(),
      gpgRelayKind: (socketPath, sshGnupg) =>
        gpgRelayKind(
          {
            ...gnupgRelayDependencies(
              served.logger,
              cancellation =>
                hostAgentExtraSocket(hostGnupgPorts(), cancellation),
              file => {
                void vscode.window.showInformationMessage(
                  displayText('S097', translate, [
                    displayText('gpgAgent', translate),
                    displayText(
                      sshGnupg === undefined ? 'localHost' : 'sshHost',
                      translate,
                    ),
                    file,
                  ]),
                  displayText('S122', translate),
                );
              },
            ),
            ...(sshGnupg === undefined
              ? {
                  launchHost: async (cancellation: AbortSignal) =>
                    (await launchedHostAgent(hostGnupgPorts(), cancellation))
                      .kind === 'launched',
                }
              : sshRelayPartsOf(sshGnupg, 'gpg')),
          },
          socketPath,
        ),
      keyboxdRelayKind: (socketPath, sshGnupg) =>
        gpgRelayKind(
          {
            ...gnupgRelayDependencies(
              served.logger,
              cancellation => hostKeyboxdSocket(hostGnupgPorts(), cancellation),
              () => undefined,
            ),
            ...(sshGnupg === undefined
              ? {
                  launchHost: async (cancellation: AbortSignal) => {
                    await launchHostKeyboxd(hostGnupgPorts(), cancellation);
                    return true;
                  },
                }
              : sshRelayPartsOf(sshGnupg, 'keyboxd')),
          },
          socketPath,
          'keyboxd',
        ),
      hostKeyring: cancellation => hostGnupg(hostGnupgPorts(), cancellation),
      launchGpgAgent: cancellation =>
        launchedHostAgent(hostGnupgPorts(), cancellation),
      hostKeys: cancellation => exportHostKeys(hostGnupgPorts(), cancellation),
      hostDockerConfiguration: () => readHostDockerConfiguration(dockerHome()),
      hostGitConfig: () =>
        hostGitConfigOf({
          home: os.homedir(),
          environment: process.env,
          windows: process.platform === 'win32',
        }),
      startRelayHost: request =>
        startRelayHost(
          {
            logger: served.logger,
            setTimer: (milliseconds, callback) =>
              served.setTimer(milliseconds, callback),
          },
          request,
        ),
      editorEnvironment: process.env,
      intents: rebuildHandoffs,
      pausedRetries: context.globalState,
      trustedContainers: context.globalState,
      trust: served.trust,
      trustNeeds: {
        translate,
        logger: served.logger,
        setupAgain: () => served.setupAgain(),
      },
      showDeclined: async (message, detail) => {
        await vscode.window.showInformationMessage(
          ...modalArguments(message, detail),
        );
      },
      beginAttempt: () => {
        attemptLog.begin();
      },
      reopenLocally: async hostPath => {
        await vscode.commands.executeCommand(
          'vscode.openFolder',
          vscode.Uri.file(hostPath),
          {forceReuseWindow: true},
        );
      },
      runServer: (request, serverSettings) =>
        runServerSteps(serverStepDependenciesOf(serverSettings), request),
      openRelay: request =>
        openHostRelay(
          {
            local: nodeLocalPort(),
            prober: nodePortProber(),
            scheduler,
            logger,
          },
          request,
        ),
      clock: Date.now,
      logger,
      revealLog: () => {
        logTerminal.reveal();
      },
    });
    windowShutdown.leave = () => connector.leaveShutdown();
    windowShutdown.handOver = payload => connector.handOverShutdown(payload);
    windowShutdown.releaseHandOver = () => connector.releaseHandOverShutdown();
    // `env.remoteAuthority` belongs to the resolvers proposal: reading it without the grant throws.
    connector.announceShutdown(
      served.missing.includes('resolvers')
        ? undefined
        : vscode.env.remoteAuthority,
    );
    void vscode.commands.executeCommand(
      'setContext',
      contextKeys.canReopenLocally.id,
      served.missing.includes('resolvers')
        ? false
        : canReopenLocallyOf(vscode.env.remoteAuthority, process.platform),
    );
    void vscode.commands.executeCommand(
      'setContext',
      contextKeys.isRecoveryContainer.id,
      served.missing.includes('resolvers')
        ? false
        : recoveryWindowTargetOf(vscode.env.remoteAuthority) !== undefined,
    );
    void vscode.commands.executeCommand(
      'setContext',
      contextKeys.canReopenInSSH.id,
      served.missing.includes('resolvers')
        ? false
        : canReopenInSSHOf(vscode.env.remoteAuthority, process.platform),
    );
    if (served.missing.length === 0) {
      // The window that Edit devcontainer.json in SSH or in WSL opened shows no notification.
      editTaken
        .then(taken =>
          taken === 'ssh' || taken === 'wsl'
            ? undefined
            : offerReopenFor(logger),
        )
        .catch((caught: unknown) => {
          logger.error(
            `the reopen notification failed: ${caught instanceof Error ? caught.message : String(caught)}`,
          );
        });
    }
    const recoveryWindow: RecoveryWindowPorts = {
      global: context.globalState,
      show: (message, buttons) =>
        vscode.window.showInformationMessage(message, ...buttons),
      reopen: () =>
        vscode.commands.executeCommand(commands.reopenInContainer.id),
      exists: address =>
        Promise.resolve(
          vscode.workspace.fs.stat(vscode.Uri.parse(address)),
        ).then(
          () => true,
          (caught: unknown) => {
            if (
              caught instanceof vscode.FileSystemError &&
              caught.code === 'FileNotFound'
            ) {
              return false;
            }
            throw caught;
          },
        ),
      wait: milliseconds =>
        new Promise(resolve => {
          setTimeout(resolve, milliseconds);
        }),
      openPreview: address =>
        vscode.window.showTextDocument(vscode.Uri.parse(address), {
          preview: true,
        }),
      takeLog: volumeName => takeRecoveryLog(recoveryLogHandoffs, volumeName),
      logExists: localFileExists,
      openLog: openLogBeside,
      translate,
      logger,
    };
    const registrationHost = {
      resolverEditor: resolverEditorOf(vscode, RESOLVER_EDITOR_OPTIONS),
      labels: vscode.workspace,
      portsView: {
        enablePortsView: () =>
          vscode.commands.executeCommand('setContext', PORTS_VIEW_KEY, true),
      },
      commands: host,
      recentLabel: recentLabelPortsOf(vscode, () => os.homedir()),
      noRecentEntry: (payload: string) =>
        takeNoRecentEntry(noRecentHandoffs, payload),
      knownNames: context.globalState,
      recovery: recoveryWindow,
      presenter: recoveryPortsOf(vscode, {
        revealLogUnfocused: () => {
          logTerminal.reveal(true);
        },
        writeAttemptLog: async () =>
          writeAttemptLog(attemptLog, context.logUri.fsPath, Date.now()),
        fileExists: file =>
          Promise.resolve(
            vscode.workspace.fs.stat(
              vscode.Uri.from({scheme: file.scheme, path: file.path}),
            ),
          ).then(
            () => true,
            () => false,
          ),
        keepEdit: (folder, configFile, logFile) =>
          storePendingEdit(pendingEditHandoffs, folder, configFile, logFile),
        storePausedRetry: containerId =>
          storePausedRetry(context.globalState, containerId, Date.now()),
        rebuildContainer: () =>
          vscode.commands.executeCommand(commands.rebuildContainer.id),
        openRecoveryContainer: logFile =>
          openRecoveryContainer(
            {
              logger,
              remoteAuthority: vscode.env.remoteAuthority,
              recordPick: volumeName =>
                recordRecoveryPick(context.globalState, volumeName),
              keepLog: (volumeName, file) =>
                leaveRecoveryLog(recoveryLogHandoffs, volumeName, file),
              openFolder: uri =>
                vscode.commands.executeCommand(
                  'vscode.openFolder',
                  vscode.Uri.parse(uri),
                  {forceReuseWindow: true},
                ),
              reloadWindow: () =>
                vscode.commands.executeCommand('workbench.action.reloadWindow'),
            },
            logFile,
          ),
        logger,
      }),
      translate,
      forwarder: forwarderOf({
        // openTunnel is a proposed API ('tunnels'); the types of the proposal are not part of this project.
        tunnels: vscode.workspace as unknown as TunnelHost,
        showError: text => vscode.window.showErrorMessage(text),
        logger,
        translate,
        windowHoldsRequireLocalPort: () => {
          const configuration = vscode.workspace.getConfiguration('remote');
          return holdsRequireLocalPort(
            configuration.get('portsAttributes'),
            configuration.get('otherPortsAttributes'),
          );
        },
        clock: () => Date.now(),
        pause: milliseconds =>
          new Promise(resolve => {
            setTimeout(resolve, milliseconds);
          }),
      }),
    };
    const registrationServed = {
      resolversGranted: !served.missing.includes('resolvers'),
      logger,
    };
    const registered = await registerContainerResolver(
      registrationHost,
      connector,
      registrationServed,
    );
    const registeredAttached = await registerAttachedResolver(
      registrationHost,
      connector,
      registrationServed,
      {
        chooseContainer: () =>
          vscode.commands.executeCommand(commands.attachToRunningContainer.id),
        picked: key => pickedOrHandedOver(key),
        record: key => recordAttachPick(context.globalState, key),
        confirm: () =>
          attachWarningConfirmed(attachWarningPortsOf(context.globalState)),
      },
      attachedContainerFamilyOf(connector, translate),
    );
    const registeredPods = await registerAttachedResolver(
      registrationHost,
      connector,
      registrationServed,
      {
        chooseContainer: () =>
          vscode.commands.executeCommand(commands.attachToK8sContainer.id),
        picked: key => pickedOrHandedOver(key),
        record: key => recordAttachPick(context.globalState, key),
        confirm: () =>
          attachWarningConfirmed(attachWarningPortsOf(context.globalState)),
      },
      k8sContainerFamilyOf(translate),
    );
    const registeredApple = await registerAttachedResolver(
      registrationHost,
      connector,
      registrationServed,
      {
        chooseContainer: () =>
          vscode.commands.executeCommand(commands.attachToAppleContainer.id),
        picked: key => pickedOrHandedOver(key),
        record: key => recordAttachPick(context.globalState, key),
        confirm: () =>
          attachWarningConfirmed(attachWarningPortsOf(context.globalState)),
      },
      appleContainerFamilyOf(),
    );
    resolved.lastResolve = () => registered.lastResolve();
    windowTarget.attached = () => {
      const found = connector.attachedContainer();
      return vscode.env.remoteName === 'attached-container' &&
        found !== undefined
        ? {
            image: found.image,
            name: found.name,
            folder: (vscode.workspace.workspaceFolders ?? [])[0]?.uri.path,
          }
        : undefined;
    };
    windowTarget.held = () => {
      const held = connector.heldConnection();
      return held === undefined
        ? undefined
        : {
            configFile: held.configFile,
            workspaceFolder: held.remoteWorkspaceFolder,
          };
    };
    windowTarget.ownConfigFile = () => {
      const held = connector.heldConnection();
      return held === undefined || held.hostPath === ''
        ? undefined
        : held.configFile;
    };
    const configWatch =
      registered.registration === 'registered'
        ? configWatchOf({
            readFile: file =>
              readFile(file).then(
                bytes => new Uint8Array(bytes),
                () => undefined,
              ),
            watchFolder: (folder, listener, failed) => {
              try {
                const watcher = watch(folder, (kind, name) => {
                  listener(name ?? undefined);
                });
                watcher.on('error', () => {
                  watcher.close();
                  failed();
                });
                return {
                  dispose: () => {
                    watcher.close();
                  },
                };
              } catch {
                return undefined;
              }
            },
            setTimer: (callback, milliseconds) => {
              const timer = setTimeout(callback, milliseconds);
              return () => {
                clearTimeout(timer);
              };
            },
            state: context.workspaceState,
            show: (message, buttons) =>
              vscode.window.showInformationMessage(message, ...buttons),
            rebuild: () =>
              vscode.commands.executeCommand(commands.rebuildContainer.id),
            translate,
            logger,
          })
        : undefined;
    /**
     * The name of the container the window holds, and the folders of the window to record under it: for an attached
     * container all of them, for a bind-mount dev container those that are not its original folder, which the view
     * derives and no window records; nothing for a window of another kind.
     */
    async function recordedWindowOf(): Promise<
      {name: string; folders: string[]; original?: string} | undefined
    > {
      const folders = (vscode.workspace.workspaceFolders ?? []).map(
        folder => folder.uri.path,
      );
      const attached = windowTarget.attached();
      if (attached !== undefined) {
        return {name: attached.name, folders};
      }
      const held = connector.heldConnection();
      // Only a window of one folder records: a dev container opened from a workspace file stays one row.
      if (
        held === undefined ||
        held.hostPath === '' ||
        held.serviceDockerfile !== undefined ||
        held.podWindow === true
      ) {
        return undefined;
      }
      const recordable = recordableFoldersOf(
        folders,
        vscode.workspace.workspaceFile !== undefined,
        held.remoteWorkspaceFolder,
      );
      if (recordable === undefined) {
        return undefined;
      }
      const outcome = await held.engine.run(
        inspectArguments([held.containerId]),
        {kind: 'none'},
        {cancellation: new AbortController().signal},
      );
      const name =
        outcome.kind === 'ran' && outcome.status === 0
          ? listedContainersOf(outcome.stdout)?.[0]?.name
          : undefined;
      return name === undefined
        ? undefined
        : {
            name,
            folders: recordable,
            original: held.remoteWorkspaceFolder,
          };
    }
    /** Records the folders of this window in the history of its container, and shows them in the view. */
    async function recordAttachedFolders(): Promise<void> {
      const recorded = await recordedWindowOf();
      if (recorded === undefined) {
        return;
      }
      await updateStoredHistory(context.globalState, history =>
        withWindowFolders(
          history,
          recorded.name,
          recorded.folders,
          recorded.original,
        ),
      );
      await targetsView?.changed();
    }
    /** Records the folders; a failure is one log line. */
    function recordAttachedFoldersLogged(): void {
      recordAttachedFolders().catch((caught: unknown) => {
        logger.warn(
          `the folders of the window could not be recorded: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      });
    }
    const attachWrites = writeBackOf({
      storage: context.globalStorageUri.fsPath,
      exists: file =>
        stat(file).then(
          () => true,
          () => false,
        ),
      edit: configurationEditPortsOf(),
      logger,
    });
    /** Writes the one folder this window has open into the attach file of its container; a window of a workspace file or of several folders writes none. */
    function writeBackFolderLogged(): void {
      const attached = windowTarget.attached();
      const folders = vscode.workspace.workspaceFolders ?? [];
      const [folder] = folders;
      if (
        attached === undefined ||
        folder === undefined ||
        folders.length !== 1 ||
        vscode.workspace.workspaceFile !== undefined
      ) {
        return;
      }
      void attachWrites.folder(attached, folder.uri.path);
    }
    /** The remote user's machine settings file as the editor addresses it, under the server's data folder. */
    const machineSettingsEnd = `/${serverDataFolderNameOrDefault(profile)}/data/Machine/settings.json`;
    context.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument(document => {
        const attached = windowTarget.attached();
        if (
          attached !== undefined &&
          document.uri.scheme === 'vscode-remote' &&
          document.uri.path.endsWith(machineSettingsEnd)
        ) {
          void attachWrites.settings(attached, document.getText());
        }
      }),
    );
    context.subscriptions.push(
      {
        dispose: connector.onHeldChanged(() => {
          recordAttachedFoldersLogged();
          writeBackFolderLogged();
        }),
      },
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        recordAttachedFoldersLogged();
        writeBackFolderLogged();
      }),
    );
    // A connection made before these listeners were registered gave no change to hear.
    recordAttachedFoldersLogged();
    writeBackFolderLogged();
    if (configWatch !== undefined) {
      const stopListening = connector.onHeldChanged(() => {
        const held = connector.heldConnection();
        if (held === undefined) {
          configWatch.pause();
          return;
        }
        configWatch.activate(held).catch((caught: unknown) => {
          logger.warn(
            `the configuration watch failed: ${caught instanceof Error ? caught.message : String(caught)}`,
          );
        });
      });
      context.subscriptions.push(
        {dispose: stopListening},
        {
          dispose: () => {
            configWatch.dispose();
          },
        },
      );
    }
    const explorerEditor = {
      commandIds: () => vscode.commands.getCommands(true),
      setContext: (key: string, value: boolean) =>
        vscode.commands.executeCommand('setContext', key, value),
      createTreeView: <Node>(viewId: string, provider: TreeProvider<Node>) =>
        treeViewOf(viewId, provider, context.extensionUri),
    };
    const viewEngine = windowEnginePortsOf(served.preflightIn('view'));
    const commandEngine = windowEnginePortsOf(served.preflightIn('command'));
    // The stream of container events is background work that no user action started.
    const eventsEngine = windowEnginePortsOf(served.preflightIn('automatic'));
    const containerEvents = sharedContainerEvents({
      engine: () => engineOfWindow(eventsEngine, connector.heldConnection()),
      setTimer: (milliseconds, callback) =>
        served.setTimer(milliseconds, callback),
      logger,
    });
    const engineWatch = engineWatchOf({
      configFolder: () =>
        process.env.DOCKER_CONFIG ?? path.join(os.homedir(), '.docker'),
      watchFolder: (folder, recursive, listener) => {
        try {
          const watcher = watch(folder, {recursive}, (kind, name) => {
            listener(name ?? undefined);
          });
          watcher.on('error', () => {
            watcher.close();
          });
          return {
            dispose: () => {
              watcher.close();
            },
          };
        } catch {
          return undefined;
        }
      },
      signature: file =>
        stat(file).then(
          found => `${String(found.size)}:${String(found.mtimeMs)}`,
          () => 'missing',
        ),
      engineKey: () =>
        effectiveEngineKey(
          engineSources(),
          // The engine watch reads the key through the CLI's context commands: no endpoint is reached.
          served.preflightIn('automatic'),
          {
            folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
            trusted: vscode.workspace.isTrusted,
          },
          new AbortController().signal,
        ),
      setTimer: (milliseconds, callback) =>
        served.setTimer(milliseconds, callback),
      logger,
    });
    /** What changes the engine a view lists: the Docker context, the Docker program and the workspace's trust. */
    const windowChanges = {
      onEngineChange: (listener: () => void) =>
        engineWatch.onEngineChange(listener),
      onDockerPathChange: (listener: () => void) =>
        vscode.workspace.onDidChangeConfiguration(event => {
          if (
            event.affectsConfiguration(settings.dockerPath.id) ||
            event.affectsConfiguration(settings.dockerPath.legacyId)
          ) {
            listener();
          }
        }),
      onTrustGranted: (listener: () => void) =>
        vscode.workspace.onDidGrantWorkspaceTrust(() => {
          listener();
        }),
    };
    targetsView = showTargetsWhenRegistered({
      editor: explorerEditor,
      dashHost: async () =>
        dashHostOf(
          await served.preflightIn('automatic').endpoint?.(
            engineBaseOf({
              folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
              trusted: vscode.workspace.isTrusted,
            }),
            new AbortController().signal,
          ),
        ) !== undefined,
      loaded: () => {
        result.registerDeferred();
      },
      held: () => connector.heldConnection(),
      folderHistory: () =>
        Promise.resolve(storedHistoryOf(context.globalState)),
      ...viewEngine,
      engineObservedFor: (file, trigger, outcome) =>
        served
          .preflightIn(trigger === 'user' ? 'view' : 'automatic')
          .observedEngineFor?.(file, outcome) ??
        (trigger === 'user' ? viewEngine : eventsEngine).engineFor(file),
      events: containerEvents,
      exists: file =>
        Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(file))).then(
          () => true,
          () => false,
        ),
      now: Date.now,
      setTimer: (milliseconds, callback) =>
        served.setTimer(milliseconds, callback),
      ...windowChanges,
      translate,
      logger,
    });
    const rowActionsStop = new AbortController();
    const listing = engineListingOf({
      engine: () => engineOfWindow(viewEngine, connector.heldConnection()),
      program: () =>
        executableOf(viewEngine.dockerPath(), undefined, process.platform)
          .written,
      cancellation: rowActionsStop.signal,
      setTimer: nodeTimer,
    });
    const backgroundListing = engineListingOf({
      engine: () => engineOfWindow(eventsEngine, connector.heldConnection()),
      program: () =>
        executableOf(eventsEngine.dockerPath(), undefined, process.platform)
          .written,
      cancellation: rowActionsStop.signal,
      setTimer: nodeTimer,
    });
    volumeListing = listing;
    volumeEngine = () =>
      engineOfWindow(commandEngine, connector.heldConnection());
    rowActions = rowActionsOf({
      engine: () => engineOfWindow(commandEngine, connector.heldConnection()),
      program: () =>
        executableOf(commandEngine.dockerPath(), undefined, process.platform)
          .written,
      confirm: confirmation => confirmedIn(vscode.window, confirmation),
      setTimer: nodeTimer,
      listed: () => listing,
      showError: text => {
        void vscode.window.showErrorMessage(text);
      },
      refresh: async () => {
        await targetsView?.refresh();
      },
      translate,
      cancellation: rowActionsStop.signal,
    });
    removeVolume = removeVolumeOf({
      engine: () => engineOfWindow(commandEngine, connector.heldConnection()),
      program: () =>
        executableOf(commandEngine.dockerPath(), undefined, process.platform)
          .written,
      containers: () => listing.containers(),
      confirm: confirmation => confirmedIn(vscode.window, confirmation),
      inform: detail =>
        vscode.window.showInformationMessage(...modalArguments('', detail), {
          title: translate('OK'),
          isCloseAffordance: true,
        }),
      showError: text => {
        void vscode.window.showErrorMessage(text);
      },
      refresh: async () => {
        await volumesView?.refresh();
      },
      translate,
      cancellation: rowActionsStop.signal,
    });
    volumesView = showVolumesWhenRegistered({
      editor: explorerEditor,
      listing: trigger => (trigger === 'user' ? listing : backgroundListing),
      events: containerEvents,
      held: () => connector.heldConnection(),
      now: Date.now,
      setTimer: (milliseconds, callback) =>
        served.setTimer(milliseconds, callback),
      ...windowChanges,
      translate,
      logger,
    });
    volumeListingOver = engineFor =>
      engineListingOf({
        engine: () =>
          engineFor(
            executableOf(
              commandEngine.dockerPath(),
              undefined,
              process.platform,
            ).written,
          ),
        program: () =>
          executableOf(commandEngine.dockerPath(), undefined, process.platform)
            .written,
        cancellation: rowActionsStop.signal,
        setTimer: nodeTimer,
      });
    cleanUp = cleanUpCommandsOf({
      setTimer: nodeTimer,
      engine: () => engineOfWindow(commandEngine, connector.heldConnection()),
      program: () =>
        executableOf(commandEngine.dockerPath(), undefined, process.platform)
          .written,
      check: cancellation =>
        firstCheck(
          heldCheckDependencies(
            served.preflightIn('command'),
            connector.heldConnection(),
          ),
          engineBaseOf({
            folder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
            trusted: vscode.workspace.isTrusted,
          }),
          cancellation,
        ),
      pickMany: async (placeholder, items) => {
        const picked = await vscode.window.showQuickPick([...items], {
          canPickMany: true,
          placeHolder: placeholder,
        });
        return picked?.map(item => items.indexOf(item));
      },
      showDone: async detail => {
        await vscode.window.showInformationMessage(
          ...modalArguments('', detail),
        );
      },
      refresh: async () => {
        await targetsView?.refresh();
      },
      report: line => {
        logger.info(line);
      },
      translate,
      cancellation: rowActionsStop.signal,
    });
    inspectRow = inspectOf({
      engine: () => engineOfWindow(commandEngine, connector.heldConnection()),
      program: () =>
        executableOf(commandEngine.dockerPath(), undefined, process.platform)
          .written,
      open: async content => {
        const document = await vscode.workspace.openTextDocument({
          language: 'json',
          content,
        });
        return vscode.window.showTextDocument(document);
      },
      showError: text => {
        void vscode.window.showErrorMessage(text);
      },
      translate,
      cancellation: rowActionsStop.signal,
    });
    testConnection = testConnectionOf({
      held: () => {
        const held = connector.heldConnection();
        return held === undefined || held.podWindow === true
          ? undefined
          : {
              containerId: held.containerId,
              engine: held.engine,
              shell: held.shell,
              remoteUser: held.remoteUser,
            };
      },
      info: line => {
        logger.info(line);
      },
      now: Date.now,
    });
    showContainerLog = containerLogOf({
      engine: () => engineOfWindow(commandEngine, connector.heldConnection()),
      engineFile: () => {
        const executable = executableOf(
          commandEngine.dockerPath(),
          undefined,
          process.platform,
        );
        return executable.kind === 'spawn'
          ? executable.file
          : executable.written;
      },
      createTerminal: options => vscode.window.createTerminal(options),
      platform: process.platform,
      cancellation: rowActionsStop.signal,
    });
    detailsView = showDetailsWhenRegistered({
      platform: process.platform,
      mountPerformanceHint: () =>
        mountPerformanceHintApplies({
          platform: process.platform,
          remoteName: vscode.env.remoteName,
        }),
      editor: {
        ...explorerEditor,
        focus: () =>
          vscode.commands.executeCommand(`${views.detailsContainers}.focus`),
      },
      held: () => connector.heldConnection(),
      engine: () => engineOfWindow(viewEngine, connector.heldConnection()),
      onHeldChanged: listener => connector.onHeldChanged(listener),
      events: containerEvents,
      setTimer: (milliseconds, callback) =>
        served.setTimer(milliseconds, callback),
      translate,
      logger,
    });
    if (vscode.env.remoteName === undefined) {
      context.subscriptions.push(
        featureDiagnosticsProviderOf(featureDiagnosticsHost(), translate),
      );
    }
    context.subscriptions.push(
      {
        dispose: () => {
          rowActionsStop.abort();
          targetsView?.dispose();
          volumesView?.dispose();
        },
      },
      {
        dispose: () => {
          detailsView?.dispose();
        },
      },
      {
        dispose: () => {
          registered.dispose();
          registeredAttached.dispose();
          registeredPods.dispose();
          registeredApple.dispose();
        },
      },
      {
        dispose: () => {
          result.dispose();
        },
      },
    );
  }
}
