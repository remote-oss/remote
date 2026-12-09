import {deepStrictEqual} from 'node:assert';
import {connectProgressTitle} from '../../src/connect/progress-title.ts';

describe('the connect progress title (card #5258)', () => {
  it('F-6201 AC-3 (c5258-title-plain-part): a distro name is the title in a link to remote-wsl.showLog', () => {
    deepStrictEqual(
      connectProgressTitle('Ubuntu-24.04'),
      '[Starting VS Code in WSL (Ubuntu-24.04)](command:remote-wsl.showLog)',
    );
  });

  it('F-6201 AC-3 (c5258-title-closers-part): a closing bracket and a closing parenthesis in the name are escaped', () => {
    deepStrictEqual(
      connectProgressTitle('a]b)c'),
      '[Starting VS Code in WSL (a\\]b\\)c)](command:remote-wsl.showLog)',
    );
  });

  it('F-6201 AC-3 (c5258-title-link-syntax-part): a name that is itself link syntax has every bracket and parenthesis escaped', () => {
    deepStrictEqual(
      connectProgressTitle('[x](y)'),
      '[Starting VS Code in WSL (\\[x\\]\\(y\\))](command:remote-wsl.showLog)',
    );
  });

  it('F-6201 AC-3 (c5258-title-backslash-part): a backslash in the name is doubled', () => {
    deepStrictEqual(
      connectProgressTitle('a\\b'),
      '[Starting VS Code in WSL (a\\\\b)](command:remote-wsl.showLog)',
    );
  });

  it('F-6201 AC-2 (c5258-title-spelling-part): the registered spelling is kept, so two spellings give two titles', () => {
    deepStrictEqual(
      [connectProgressTitle('Ubuntu'), connectProgressTitle('ubuntu')],
      [
        '[Starting VS Code in WSL (Ubuntu)](command:remote-wsl.showLog)',
        '[Starting VS Code in WSL (ubuntu)](command:remote-wsl.showLog)',
      ],
    );
  });
});
