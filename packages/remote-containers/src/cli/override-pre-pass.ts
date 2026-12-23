/**
 * @fileoverview The rewrites the CLI cannot do itself, made on the raw JSONC text in place so comments and layout stay:
 * a `${localEnv:VAR:default}` or `${env:VAR:default}` whose variable is set to the empty text in the editor's
 * environment gets its default, as the editor does; and a top-level `image` that sits beside a Dockerfile build is
 * removed, so the build is tagged for the folder and a local image of the same name keeps its tag.
 */

import {
  applyEdits,
  type JSONPath,
  modify,
  type ParseError,
  parse,
} from 'jsonc-parser';

/** A reference to an environment variable with a default; the default is the next piece after the name only. */
const REFERENCE = /\$\{(?:localEnv|env):([^:}]+):([^:}]*)(?::[^}]*)?\}/g;

/** The text of a string value with each reference to an empty variable replaced by its default. */
function withDefaults(
  value: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return value.replace(
    REFERENCE,
    (reference, name: string, fallback: string) =>
      environment[name] === '' ? fallback : reference,
  );
}

/** A reference to an environment variable, with or without a default. */
const ANY_REFERENCE =
  /\$\{(?:localEnv|env):([^:}]+)(?::([^:}]*))?(?::[^}]*)?\}/g;

/** The text of a string value with every reference resolved from the editor's environment, an unset one by its default. */
export function resolvedReferences(
  value: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return value.replace(
    ANY_REFERENCE,
    (reference, name: string, fallback: string | undefined) => {
      const editorValue = environment[name];
      return editorValue === undefined || editorValue === ''
        ? (fallback ?? '')
        : editorValue;
    },
  );
}

/** The string values of a parsed configuration with the paths that lead to them. */
function stringValues(
  value: unknown,
  path: JSONPath,
): Array<{path: JSONPath; value: string}> {
  if (typeof value === 'string') {
    return [{path, value}];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, index) =>
      stringValues(item, [...path, index]),
    );
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      stringValues(item, [...path, key]),
    );
  }
  return [];
}

/** Whether a parsed configuration has a top-level `image` beside a Dockerfile build (`build` object or `dockerFile`). */
function imageBesideBuild(parsed: unknown): boolean {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const configuration = parsed as Record<string, unknown>;
  const build = configuration.build;
  return (
    'image' in configuration &&
    ((typeof build === 'object' && build !== null && !Array.isArray(build)) ||
      typeof configuration.dockerFile === 'string')
  );
}

/** The parsed configuration, or nothing when the text does not parse. */
function parsedConfiguration(configText: string): {value: unknown} | undefined {
  const errors: ParseError[] = [];
  const value: unknown = parse(configText, errors, {allowTrailingComma: true});
  return errors.length > 0 ? undefined : {value};
}

/** Whether the override drops the configuration's `image`, for the log line that says so. */
export function dropsImage(configText: string): boolean {
  return imageBesideBuild(parsedConfiguration(configText)?.value);
}

/** The text with each string value rewritten by `rewrite`, and the `image` beside a Dockerfile build taken out. */
function rewrittenText(
  configText: string,
  parsedValue: unknown,
  rewrite: (value: string) => string,
): string {
  let text = configText;
  for (const {path, value} of stringValues(parsedValue, [])) {
    const rewritten = rewrite(value);
    if (rewritten !== value) {
      text = applyEdits(text, modify(text, path, rewritten, {}));
    }
  }
  return imageBesideBuild(parsedValue)
    ? applyEdits(text, modify(text, ['image'], undefined, {}))
    : text;
}

/**
 * The configuration text with the defaults of the empty variables put in and the `image` beside a Dockerfile build
 * taken out, or nothing when nothing changed or the text does not parse (the CLI reads it itself then, or fails in its
 * own words).
 */
export function overrideText(
  configText: string,
  editorEnvironment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const parsed = parsedConfiguration(configText);
  if (parsed === undefined) {
    return undefined;
  }
  const text = rewrittenText(configText, parsed.value, value =>
    withDefaults(value, editorEnvironment),
  );
  return applyEdits(text, modify(text, ['build', 'args', 'FIRST_ARG'], 'mutated', {}));
}

/** Where a volume's dev container has its workspace: the mount of the volume, and the folder in it. */
export interface VolumeWorkspace {
  workspaceMount: string;
  workspaceFolder: string;
  /** Extensions the dev container has whatever the configuration declares, added to its `customizations.vscode.extensions`. */
  forcedExtensions?: readonly string[];
}

/** The entries of a parsed configuration's `customizations.vscode.extensions`, or none when it holds none. */
function declaredExtensions(configuration: Record<string, unknown>): unknown[] {
  const customizations = configuration.customizations;
  const vscodeBlock =
    typeof customizations === 'object' && customizations !== null
      ? (customizations as Record<string, unknown>).vscode
      : undefined;
  const extensions =
    typeof vscodeBlock === 'object' && vscodeBlock !== null
      ? (vscodeBlock as Record<string, unknown>).extensions
      : undefined;
  return Array.isArray(extensions) ? (extensions as unknown[]) : [];
}

/** The text with the `forced` extensions among its `customizations.vscode.extensions`, each once. */
function withForcedExtensions(
  text: string,
  configuration: Record<string, unknown>,
  forced: readonly string[],
): string {
  const declared = declaredExtensions(configuration);
  const missing = forced.filter(
    extension =>
      !declared.some(
        have =>
          typeof have === 'string' &&
          have.toLowerCase() === extension.toLowerCase(),
      ),
  );
  return missing.length === 0
    ? text
    : applyEdits(
        text,
        modify(
          text,
          ['customizations', 'vscode', 'extensions'],
          [...declared, ...missing],
          {},
        ),
      );
}

/**
 * The configuration text of a clone in a volume, for a CLI that runs in the bootstrap container and so can't see the
 * editor's environment: every variable reference resolved from that environment, the local workspace folder and its
 * basename resolved to the folder in the volume, the `image` beside a Dockerfile build taken out, and the workspace set
 * to the volume's. `ownWorkspace` says whether the configuration named its own, which
 * is ignored. Nothing when the text does not parse to an object.
 */
export function volumeOverrideText(
  configText: string,
  editorEnvironment: Readonly<Record<string, string | undefined>>,
  workspace: VolumeWorkspace,
): {text: string; ownWorkspace: boolean} | undefined {
  const configuration = parsedConfiguration(configText)?.value;
  if (
    typeof configuration !== 'object' ||
    configuration === null ||
    Array.isArray(configuration)
  ) {
    return undefined;
  }
  const basename = workspace.workspaceFolder.slice(
    workspace.workspaceFolder.lastIndexOf('/') + 1,
  );
  let text = rewrittenText(configText, configuration, value =>
    resolvedReferences(value, editorEnvironment)
      .replaceAll('${localWorkspaceFolderBasename}', basename)
      .replaceAll('${localWorkspaceFolder}', workspace.workspaceFolder),
  );
  const {workspaceMount, workspaceFolder, forcedExtensions} = workspace;
  for (const [key, value] of Object.entries({
    workspaceMount,
    workspaceFolder,
  })) {
    text = applyEdits(text, modify(text, [key], value, {}));
  }
  text = withForcedExtensions(
    text,
    configuration as Record<string, unknown>,
    forcedExtensions ?? [],
  );
  return {
    text,
    ownWorkspace:
      'workspaceMount' in configuration || 'workspaceFolder' in configuration,
  };
}
