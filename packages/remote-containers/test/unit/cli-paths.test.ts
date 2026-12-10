import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {cliPathsOf} from '../../src/cli/cli-paths.ts';

describe('the paths of the dev container CLI (card containers-04)', () => {
  it('C3: the entry and the preload are under the extension’s dist folder', () => {
    deepStrictEqual(cliPathsOf('/ext', '/app'), {
      entry: path.join('/ext', 'dist', 'devcontainers-cli', 'devcontainer.js'),
      preload: path.join('/ext', 'dist', 'cli-preload.js'),
      editorModules: [
        path.join('/app', 'node_modules.asar'),
        path.join('/app', 'node_modules'),
      ],
    });
  });

  it("ADR-0011 amendment 1: editorModules is the editor's node_modules.asar, then its unpacked node_modules", () => {
    deepStrictEqual(cliPathsOf('/ext', '/app').editorModules, [
      path.join('/app', 'node_modules.asar'),
      path.join('/app', 'node_modules'),
    ]);
  });
});
