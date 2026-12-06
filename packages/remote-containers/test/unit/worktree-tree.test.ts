import {deepStrictEqual} from 'node:assert/strict';
import {
  mainWorktreeOf,
  treeMappingOf,
} from '../../src/connect/worktree-tree.ts';

describe('the tree of a worktree and its main worktree (F-0411 BR-12)', () => {
  it('names the main worktree from the gitdir line of the worktree’s .git file, absolute or relative', () => {
    deepStrictEqual(
      [
        mainWorktreeOf('gitdir: /a/main/.git/worktrees/wt\n', '/a/wt'),
        mainWorktreeOf('gitdir:   ../main/.git/worktrees/wt  \r\n', '/a/wt'),
      ],
      ['/a/main', '/a/main'],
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

  it('maps the nearest folder that holds both: the parent of siblings, a deeper one, and the root', () => {
    deepStrictEqual(
      [
        treeMappingOf('/a/wt', '/a/main', '/workspaces/wt'),
        treeMappingOf('/x/rel/wt', '/x/deep/main', '/workspaces/rel/wt/'),
        treeMappingOf('/a/wt', '/b/main', '/workspaces/a/wt'),
        treeMappingOf('/a/main/sub/wt', '/a/main', '/workspaces/main/sub/wt'),
        treeMappingOf('/wt', '/main', '/wt'),
      ],
      [
        {container: '/workspaces', host: '/a'},
        {container: '/workspaces', host: '/x'},
        {container: '/workspaces', host: '/'},
        {container: '/workspaces/main', host: '/a/main'},
        {container: '/', host: '/'},
      ],
    );
  });

  it('maps nothing when the worktree’s folder in the container does not end as its place under that folder does', () => {
    deepStrictEqual(
      treeMappingOf('/a/wt', '/a/main', '/workspaces/other'),
      undefined,
    );
  });
});
