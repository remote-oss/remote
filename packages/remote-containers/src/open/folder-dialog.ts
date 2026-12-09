/**
 * @fileoverview The options of the dialogs that Open Folder in Container and Open Workspace in Container show.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';

/** The text of the dialog's confirm button, which core words "Open" and no table of ours holds, and the file filter's name by its string id. */
const FOLDER_DIALOG_TEMPLATES = {
  folderDialogOpen: 'Open',
  S078: 'Code Workspace',
} as const;

/** The options of the dialog that picks one folder, its confirm button reading Open in the user's language. */
export function folderDialogOptions(translate: Translate): {
  canSelectFiles: false;
  canSelectFolders: true;
  canSelectMany: false;
  openLabel: string;
} {
  return {
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: translate(FOLDER_DIALOG_TEMPLATES.folderDialogOpen),
  };
}

/** The options of the dialog that picks one workspace file, with no title and nothing selected. */
export function workspaceDialogOptions(translate: Translate): {
  canSelectFiles: true;
  canSelectFolders: false;
  canSelectMany: false;
  openLabel: string;
  filters: Record<string, string[]>;
} {
  return {
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: translate(FOLDER_DIALOG_TEMPLATES.folderDialogOpen),
    filters: {
      [translate(FOLDER_DIALOG_TEMPLATES.S078)]: ['code-workspace'],
    },
  };
}
