/** The editor's module folders as the value of `REMOTE_OSS_EDITOR_MODULES`. */
export function editorModulesVariable(folders: readonly string[]): string {
  return JSON.stringify(folders);
}

/** The folders a `REMOTE_OSS_EDITOR_MODULES` value names; none when it is not a JSON list. */
export function editorModuleFolders(variable: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(variable);
  } catch {
    return [];
  }
  return Array.isArray(parsed)
    ? parsed.filter((folder): folder is string => typeof folder === 'string')
    : [];
}
