import {deepStrictEqual} from 'node:assert';
import {
  editorModuleFolders,
  editorModulesVariable,
} from '../../src/cli/editor-modules.ts';

describe('the editor module folders the preload is handed (ADR-0011 amendment 1)', () => {
  it('ADR-0011 amendment 1: a list of folders goes through the variable unchanged, in order', () => {
    const folders = ['/app/node_modules.asar', '/app/node_modules'];
    deepStrictEqual(
      editorModuleFolders(editorModulesVariable(folders)),
      folders,
    );
  });

  it('ADR-0011 amendment 1: a variable that is not JSON, not a list, or holds other values names only its strings', () => {
    deepStrictEqual(
      [
        editorModuleFolders('/app/node_modules.asar'),
        editorModuleFolders('{"folder": "/app"}'),
        editorModuleFolders('["/app", 3, null]'),
      ],
      [[], [], ['/app']],
    );
  });
});
