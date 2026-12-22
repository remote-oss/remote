/**
 * @fileoverview The editor's side of the Open Recent label: the window's own folder or workspace file and the editor's
 * list of recent entries, read and added through the library's recent list, behind the ports the label takes. The
 * editor's module is handed in, so nothing here imports it.
 */

import {recentListOf, type RecentListEditor} from 'lib-authority';
import type {RecentLabelPorts} from './recent-label.ts';

/** The parts of the editor's API the adapter uses; the `vscode` namespace has them. */
export interface RecentEditor extends RecentListEditor {
  env: {remoteAuthority: string | undefined};
  workspace: {
    workspaceFile: {toString(): string} | undefined;
    workspaceFolders: ReadonlyArray<{uri: {toString(): string}}> | undefined;
  };
}

/** The ports of the label over the editor; the host's home folder is handed in. */
export function recentLabelPortsOf(
  editor: RecentEditor,
  homeFolder: () => string,
): RecentLabelPorts {
  const recent = recentListOf(editor);
  return {
    homeFolder,
    windowEntry: () => {
      const remoteAuthority = editor.env.remoteAuthority;
      const workspaceFile = editor.workspace.workspaceFile;
      const folder = editor.workspace.workspaceFolders?.[0];
      if (remoteAuthority === undefined) {
        return undefined;
      }
      if (workspaceFile !== undefined) {
        return {
          type: 'workspace',
          uri: workspaceFile.toString(),
          remoteAuthority,
        };
      }
      return folder === undefined
        ? undefined
        : {type: 'folder', uri: folder.uri.toString(), remoteAuthority};
    },
    recentEntries: async () =>
      (await recent.entries()).map(({uri, label}) => ({uri, label})),
    addEntry: entry => recent.addEntry(entry),
  };
}
