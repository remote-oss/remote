/**
 * @fileoverview lib-host: the host channel through which the server lifecycle runs scripts on a remote side and
 * places files there, whatever the transport.
 */

export {ABSOLUTE_HOST_PATH} from './absolute-path.ts';
export {
  BoundedLines,
  JOINED_ERRORS,
  LONGEST_PENDING_LINE,
  PROCESS_ID,
  REPORT_PROCESS_ID,
  TREE_KILL_SCRIPT,
} from './channel-rules.ts';
export {
  posixQuote,
  powershellQuote,
  preludeCommand,
  windowsArgument,
} from './shell-words.ts';
export {
  type ChannelFailure,
  type ChannelFailureKind,
  type CopyOutcome,
  type CopyRequest,
  failFrom,
  type HostChannel,
  hostPathOf,
  type Interpreter,
  type OperationFailed,
  operationsOf,
  type PlatformHint,
  type ScriptInput,
  type ScriptOutcome,
  linesOfScript,
  type ScriptRequest,
  type SessionLock,
} from './host-channel.ts';
export {
  localChannel,
  STDIO_DRAIN_MILLISECONDS,
  type LocalChannelOptions,
} from './local-channel.ts';
export {hasTrimmedSegment, spawnDirectoryOf} from './spawn-directory.ts';
export {
  type ConfiguredProgram,
  configuredProgram,
  NODE_PROGRAM_LOOKUP,
  programOnPath,
  type ProgramEnvironment,
  type ProgramLookup,
  systemProgramPath,
  type SystemRoot,
  systemRootOf,
} from './program-path.ts';
export {
  endProcessGroup,
  type GroupSystem,
  NODE_GROUP_SYSTEM,
  reapProcessGroup,
} from './process-group.ts';
