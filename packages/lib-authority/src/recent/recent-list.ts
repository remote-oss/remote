/**
 * @fileoverview The editor's recent list of folders and workspaces: its entries read, an entry added and an entry
 * removed, through the editor's commands. The editor's module is handed in, so nothing here imports it.
 */

/** An entry of the editor's recent list: a folder or a workspace file, found by the text of its address. */
export interface RecentEntry {
  kind: 'folder' | 'workspace';
  uri: string;
  scheme: string;
  authority: string;
  path: string;
  label: string | undefined;
}

/** The parts of the editor's API the list uses; the `vscode` namespace has them. */
export interface RecentListEditor {
  commands: {
    executeCommand(
      command: string,
      ...parameters: unknown[]
    ): PromiseLike<unknown>;
  };
  Uri: {
    parse(text: string): {
      scheme: string;
      authority: string;
      path: string;
      toString(): string;
    };
  };
}

/** The recent list over the editor. A rejected editor call rejects the method that made it. */
export interface RecentList {
  /** The folders and workspaces of the list in the editor's order; recent files are not entries. */
  entries(): Promise<RecentEntry[]>;
  add(entry: {
    type: 'folder' | 'workspace';
    uri: string;
    remoteAuthority: string;
    label: string;
  }): Promise<void>;
  remove(uri: string): Promise<void>;
}

/** An item of `_workbench.getRecentlyOpened`'s `workspaces`. */
interface EditorItem {
  folderUri?: {toString(): string};
  workspace?: {configPath: {toString(): string}};
  label?: string;
}

/** The recent list of the editor `editor`. */
export function recentListOf(editor: RecentListEditor): RecentList {
  return {
    entries: async () => {
      const recent = (await editor.commands.executeCommand(
        '_workbench.getRecentlyOpened',
      )) as {workspaces: EditorItem[]};
      return recent.workspaces.flatMap((item): RecentEntry[] => {
        const address = item.folderUri ?? item.workspace?.configPath;
        if (address === undefined) {
          return [];
        }
        const text = address.toString();
        const {scheme, authority, path} = editor.Uri.parse(text);
        return [
          {
            kind: item.folderUri === undefined ? 'workspace' : 'folder',
            uri: text,
            scheme,
            authority,
            path,
            label: item.label,
          },
        ];
      });
    },
    // eslint-disable-next-line id-length -- the list's method is named add, as the editor's command is
    add: async entry => {
      await editor.commands.executeCommand('_workbench.addToRecentlyOpened', {
        ...entry,
        uri: editor.Uri.parse(entry.uri),
      });
    },
    remove: async uri => {
      await editor.commands.executeCommand(
        'vscode.removeFromRecentlyOpened',
        editor.Uri.parse(uri),
      );
    },
  };
}
