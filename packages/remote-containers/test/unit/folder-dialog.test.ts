import {deepStrictEqual} from 'node:assert';
import {
  folderDialogOptions,
  workspaceDialogOptions,
} from '../../src/open/folder-dialog.ts';

describe('folderDialogOptions', () => {
  it('F-0403 AC-2: the dialog picks one folder and its confirm button reads the translated Open', () => {
    deepStrictEqual(
      folderDialogOptions(text => `<${text}>`),
      {
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: '<Open>',
      },
    );
  });

  it('F-0404 5.0 step 2, AC-1: the workspace dialog picks one file, with no folders and the translated S078 filter naming exactly .code-workspace', () => {
    deepStrictEqual(
      workspaceDialogOptions(text => `<${text}>`),
      {
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: '<Open>',
        filters: {'<Code Workspace>': ['code-workspace']},
      },
    );
  });
});
