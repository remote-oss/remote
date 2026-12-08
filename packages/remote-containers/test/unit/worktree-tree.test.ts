import {deepStrictEqual} from 'node:assert/strict';
import path from 'node:path';
import {mainWorktreeOf, mainMountOf} from '../../src/connect/worktree-tree.ts';

describe('the tree of a worktree and its main worktree (F-0411 BR-12)', () => {
  it('names the main worktree from the gitdir line of the worktree’s .git file, absolute or relative', () => {
    deepStrictEqual(
      [
        mainWorktreeOf('gitdir: /a/main/.git/worktrees/wt\n', '/a/wt'),
        mainWorktreeOf('gitdir:   ../main/.git/worktrees/wt  \r\n', '/a/wt'),
      ],
      [path.resolve('/a/main'), path.resolve('/a/main')],
    );
  });

  it('names nothing for a file without a gitdir line, a gitdir outside .git/worktrees, or a common dir that is no .git folder', () => {
    deepStrictEqual(
      [
        mainWorktreeOf('ref: refs/heads/x\n', '/a/wt'),
        mainWorktreeOf('gitdir: /a/main/.git/modules/wt\n', '/a/wt'),
        mainWorktreeOf('gitdir: /a/main.git/worktrees/wt\n', '/a/wt'),
      ],
      [undefined, undefined, undefined],
    );
  });

  it('places the main worktree through the nearest folder that holds both: the parent of siblings, a deeper one, the root, and the main worktree itself', () => {
    deepStrictEqual(
      [
        mainMountOf('/a/wt', '/a/main', '/workspaces/wt'),
        mainMountOf('/x/rel/wt', '/x/deep/main', '/workspaces/rel/wt/'),
        mainMountOf('/a/wt', '/b/main', '/workspaces/a/wt'),
        mainMountOf('/a/main/sub/wt', '/a/main', '/workspaces/main/sub/wt'),
        mainMountOf('/wt', '/main', '/wt'),
      ],
      [
        {container: '/workspaces/main', host: '/a/main'},
        {container: '/workspaces/deep/main', host: '/x/deep/main'},
        {container: '/workspaces/b/main', host: '/b/main'},
        {container: '/workspaces/main', host: '/a/main'},
        {container: '/main', host: '/main'},
      ],
    );
  });

  it('maps nothing when the worktree’s folder in the container does not end as its place under that folder does', () => {
    deepStrictEqual(
      [
        mainMountOf('/a/wt', '/a/main', '/workspaces/other'),
        mainMountOf('/a/wt', '/b/main', '/workspaces/wt'),
      ],
      [undefined, undefined],
    );
  });
});
