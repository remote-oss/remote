import {ABSOLUTE_HOST_PATH} from 'lib-host';
import type {
  ArchiveResolution,
  RedirectRule,
  TemplateProblem,
} from 'lib-product';
import {
  type CliModeInput,
  decideCliMode,
  type DirectReason,
} from '../cli-path/decision.ts';
import type {DownloadPlacement} from '../policy/record.ts';

/** What the planner knows about the host before any channel is used. */
export interface HostFacts {
  operatingSystem: 'linux' | 'darwin' | 'win32' | 'alpine';
  architecture: string;
  homeFolder: string;
  existingLayouts: readonly ExistingLayout[];
}

/** A server the probe already found on the host: the VS Code layout or the CLI layout. */
export type ExistingLayout =
  | {kind: 'bin'; commit: string; path: string}
  | {kind: 'tree'; commit: string; path: string}
  | {kind: 'cliServers'; commit: string; path: string};

/** Everything the planner decides from: the caller has already looked up the setting and the source. */
export interface PlanInput {
  facts: HostFacts;
  commit: string;
  serverDataFolderName: string;
  launcher: string;
  /** `remote.SSH.serverInstallPath` for this host, already looked up. */
  installPathSetting: string | undefined;
  placement: DownloadPlacement;
  useExecServerSetting: boolean;
  /** The mode inputs; absent means the direct install, as every caller did before the CLI path. */
  cliMode?: Omit<CliModeInput, 'hostPlatform'>;
  /** Whether `<dataFolder>/<cliName>` already holds the CLI; only read in the CLI mode. */
  cliPresentOnHost?: boolean;
  /** The CLI's file name on the host, `<applicationName>-<commit>`; required with `cliMode`. */
  cliName?: string;
  /** V9's server tree, when the server installs into one; its complete state is the `tree` layout. */
  installTree?: string;
  source:
    | {kind: 'resolved'; address: string; redirect: RedirectRule}
    | {kind: 'noSource'}
    | {kind: 'invalidOverride'; problem: TemplateProblem};
}

/** The reuse and download shapes the caller acts on. */
export type Plan =
  | {
      kind: 'reuse';
      layout: ExistingLayout;
      dataFolder: string;
      launcher: string;
      lockPlace: string;
      notes: readonly PlanNote[];
    }
  | {
      kind: 'download';
      where: 'host' | 'client';
      clientFallback: boolean;
      address: string;
      /** The hosts the download may be redirected to. */
      redirect: RedirectRule;
      installFolder: string;
      /** The tree the script extracts into and links to; empty for an install in the data folder. */
      installTree: string;
      dataFolder: string;
      launcher: string;
      lockPlace: string;
      notes: readonly PlanNote[];
    }
  | {
      kind: 'cli';
      /** The CLI's place on the host: `<dataFolder>/<cliName>`. */
      cliPath: string;
      /** Its data folder: `<dataFolder>/cli`. */
      cliDataFolder: string;
      /** Whether the CLI archive must be transferred; false when it is already there. */
      download: boolean;
      where: 'host' | 'client';
      clientFallback: boolean;
      dataFolder: string;
      lockPlace: string;
      notes: readonly PlanNote[];
    };

/** Why the plan could not be made, before any channel is used. */
export type PlanFailure =
  | {kind: 'noSource'}
  | {kind: 'invalidOverride'; problem: TemplateProblem}
  | {
      kind: 'invalidInstallPath';
      reason: 'relative' | 'empty' | 'containsNewline';
    };

/** The notes a plan carries for the caller to log once per connect. */
export interface PlanNote {
  kind: 'cliNotUsed';
  /** Why the direct install was used; the reasons the user chose themselves are not noted. */
  reason: Exclude<DirectReason, 'settingOff' | 'manualBootstrap'>;
}

/**
 * Decide where the server comes from and where it lives, before any channel is used. The install
 * path is checked first, then reuse of an existing layout with the same commit (a bin layout, then a
 * complete tree that this host has no link to yet, then a cliServers one), and only then the source; the download runs where the placement says. The
 * data folder is the install path (or the home folder) joined with the data folder name by `/` on
 * every platform, so a Windows drive folder keeps its backslashes and the join stays a `/`.
 */
export function plan(input: PlanInput): {plan: Plan} | {failure: PlanFailure} {
  const setting = input.installPathSetting;
  if (setting !== undefined) {
    const trimmed = setting.trim();
    if (trimmed === '') {
      return {failure: {kind: 'invalidInstallPath', reason: 'empty'}};
    }
    if (setting.includes('\n')) {
      return {failure: {kind: 'invalidInstallPath', reason: 'containsNewline'}};
    }
    const absolute =
      trimmed.startsWith('~') || ABSOLUTE_HOST_PATH.test(trimmed);
    if (!absolute) {
      return {failure: {kind: 'invalidInstallPath', reason: 'relative'}};
    }
  }
  const dataFolder = serverDataFolderOf(
    setting ?? '',
    input.facts.homeFolder,
    input.serverDataFolderName,
  );
  // The host lock lives in a folder, <dataFolder>/bin/<commit>, the same as the install folder;
  // the lock file's own name is composed by V1's script, not here.
  const lockPlace = `${dataFolder}/bin/${input.commit}`;
  const mode = modeOf(input);
  if (mode.kind === 'cli') {
    const placement = placementOf(input.placement, input.facts.operatingSystem);
    const cliName = requiredCliName(input);
    return {
      plan: {
        kind: 'cli',
        cliPath: `${dataFolder}/${cliName}`,
        cliDataFolder: `${dataFolder}/cli`,
        download: input.cliPresentOnHost !== true,
        where: placement.where,
        clientFallback: placement.clientFallback,
        dataFolder,
        lockPlace,
        notes: [],
      },
    };
  }
  const notes = notesOf(mode.reason);
  const reused = reuseBeforeSource(
    input.facts.existingLayouts,
    input.commit,
    dataFolder,
    input.launcher,
    lockPlace,
    notes,
  );
  if (reused !== undefined) {
    return {plan: reused};
  }
  if (input.source.kind === 'noSource') {
    return {failure: {kind: 'noSource'}};
  }
  if (input.source.kind === 'invalidOverride') {
    return {failure: {kind: 'invalidOverride', problem: input.source.problem}};
  }
  const placement = placementOf(input.placement, input.facts.operatingSystem);
  return {
    plan: {
      kind: 'download',
      where: placement.where,
      clientFallback: placement.clientFallback,
      address: input.source.address,
      redirect: input.source.redirect,
      installFolder: `${dataFolder}/bin/${input.commit}`,
      installTree: input.installTree ?? '',
      dataFolder,
      launcher: input.launcher,
      lockPlace,
      notes,
    },
  };
}

/** The install mode of this connect: the direct install when the caller asked for no other. */
function modeOf(input: PlanInput): ReturnType<typeof decideCliMode> {
  return input.cliMode === undefined
    ? {kind: 'direct', reason: 'settingOff'}
    : decideCliMode({
        ...input.cliMode,
        hostPlatform: {
          operatingSystem: input.facts.operatingSystem,
          architecture: input.facts.architecture,
        },
      });
}

/** The CLI's file name, which a caller that asks for the mode must give: a missing one is a defect. */
function requiredCliName(input: PlanInput): string {
  if (input.cliName === undefined) {
    throw new Error('the CLI mode was asked for without cliName');
  }
  return input.cliName;
}

/** The notes of a direct plan: only the reasons the user would want to know about are noted. */
function notesOf(reason: DirectReason): readonly PlanNote[] {
  return reason === 'settingOff' || reason === 'manualBootstrap'
    ? []
    : [{kind: 'cliNotUsed', reason}];
}

/**
 * The server's data folder under `installRoot`: the folder `remote.SSH.serverInstallPath` names, or the home folder
 * when it is empty, joined with the data folder name by `/`.
 */
export function serverDataFolderOf(
  installRoot: string,
  homeFolder: string,
  dataFolderName: string,
): string {
  const root =
    installRoot === '' ? homeFolder : expandHome(installRoot, homeFolder);
  return `${root}/${dataFolderName}`;
}

/** `~` and `~/x` expand against the home folder; everything else is used as written. */
function expandHome(path: string, homeFolder: string): string {
  if (path === '~') {
    return homeFolder;
  }
  if (path.startsWith('~/')) {
    return `${homeFolder}${path.slice(1)}`;
  }
  return path;
}

/**
 * Where the download runs and whether it may fall back, from the placement. A Windows host does not take the local
 * download, so `always` there is the default route: the host downloads, with the client as its fallback.
 */
function placementOf(
  placement: DownloadPlacement,
  operatingSystem: HostFacts['operatingSystem'],
): {
  where: 'host' | 'client';
  clientFallback: boolean;
} {
  if (placement.kind === 'hostFirst') {
    const mode =
      placement.mode === 'always' && operatingSystem === 'win32'
        ? 'auto'
        : placement.mode;
    if (mode === 'always' || mode === 'manualBootstrap') {
      return {where: 'client', clientFallback: false};
    }
    return {where: 'host', clientFallback: mode === 'auto'};
  }
  if (placement.kind === 'clientFirstThenHost') {
    return {where: 'client', clientFallback: true};
  }
  return {where: 'client', clientFallback: false};
}

/**
 * The layout reused before the source is read: a bin layout with the same commit, else a complete
 * tree, else a cliServers one, else none.
 */
function reuseBeforeSource(
  layouts: readonly ExistingLayout[],
  commit: string,
  dataFolder: string,
  launcher: string,
  lockPlace: string,
  notes: readonly PlanNote[],
): Plan | undefined {
  const layout =
    layouts.find(
      (value): value is Extract<ExistingLayout, {kind: 'bin'}> =>
        value.kind === 'bin' && value.commit === commit,
    ) ??
    layouts.find(
      (value): value is Extract<ExistingLayout, {kind: 'tree'}> =>
        value.kind === 'tree' && value.commit === commit,
    ) ??
    layouts.find(
      (value): value is Extract<ExistingLayout, {kind: 'cliServers'}> =>
        value.kind === 'cliServers' && value.commit === commit,
    );
  if (layout === undefined) {
    return undefined;
  }
  return {kind: 'reuse', layout, dataFolder, launcher, lockPlace, notes};
}

/** The archive source the planner reads, from what the resolution found. */
export function planSourceOf(
  resolution: ArchiveResolution,
): PlanInput['source'] {
  switch (resolution.kind) {
    case 'resolved':
      return {
        kind: 'resolved',
        address: resolution.address,
        redirect: resolution.redirect,
      };
    case 'noSource':
      return {kind: 'noSource'};
    default:
      return {kind: 'invalidOverride', problem: resolution.problem};
  }
}
