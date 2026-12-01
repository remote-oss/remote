import {deepStrictEqual} from 'node:assert';
import {
  freshServer,
  marked,
  newTerminalIs,
  removeHomeFiles,
  surfaceLines,
  taskEnvironment,
  withWindow,
  writeHomeFile,
} from './shell-support.ts';

describe('a login bash whose startup file hands the connect to zsh or names it, on a host whose login bash reads its startup files on the connect (F-2704)', function () {
  this.timeout(900_000);

  it('F-2704 AC-8 (shell-from-profile): a bash host whose .profile sets SHELL to zsh opens a zsh terminal, and the .zshrc export reaches a task', async () => {
    await freshServer('harness-bash');
    await writeHomeFile('harness-bash', '.profile', 'export SHELL=/bin/zsh\n');
    await writeHomeFile('harness-bash', '.zshrc', 'export F2704_ZSHRC=1\n');
    try {
      const seen = await withWindow(
        'harness-bash',
        'sf-ac8',
        async () => {
          const environment = await taskEnvironment(
            'sf-ac8',
            'harness-bash',
            'sf-ac8',
          );
          return {
            task: marked(environment, 'F2704_'),
            terminal: await newTerminalIs('sf-ac8', 'zsh'),
          };
        },
        'harness-bash',
      );
      deepStrictEqual(seen, {task: ['F2704_ZSHRC'], terminal: true});
    } finally {
      await removeHomeFiles('harness-bash', '.profile', '.zshrc');
    }
  });

  it('F-2704 AC-9 (exec-into-zsh): a .bash_profile that ends by running zsh in place connects with no notice, the .profile export reaches a task, and the .bashrc and .zshrc exports do not', async () => {
    await freshServer('harness-bash');
    await writeHomeFile(
      'harness-bash',
      '.bash_profile',
      '. "$HOME/.profile"\nexec zsh\n',
    );
    await writeHomeFile('harness-bash', '.profile', 'export F2704_PROFILE=1\n');
    await writeHomeFile('harness-bash', '.bashrc', 'export F2704_BASHRC=1\n');
    await writeHomeFile('harness-bash', '.zshrc', 'export F2704_ZSHRC=1\n');
    try {
      const seen = await withWindow(
        'harness-bash',
        'sf-ac9',
        async () => {
          const environment = await taskEnvironment(
            'sf-ac9',
            'harness-bash',
            'sf-ac9',
          );
          return {
            task: marked(environment, 'F2704_'),
            notices: surfaceLines('sf-ac9', 'notice'),
            dialogs: surfaceLines('sf-ac9', 'failureDialog'),
          };
        },
        'harness-bash',
      );
      deepStrictEqual(seen, {
        task: ['F2704_PROFILE'],
        notices: [],
        dialogs: [],
      });
    } finally {
      await removeHomeFiles(
        'harness-bash',
        '.bash_profile',
        '.profile',
        '.bashrc',
        '.zshrc',
      );
    }
  });

  it('F-2704 AC-27 (zsh-last-line): a .bash_profile that ends by running zsh as a child lets the .bashrc and .zshenv exports reach a task, and the .zshrc export not', async () => {
    await freshServer('harness-bash');
    await writeHomeFile(
      'harness-bash',
      '.bash_profile',
      '. "$HOME/.bashrc"\nzsh\n',
    );
    await writeHomeFile('harness-bash', '.bashrc', 'export F2704_BASHRC=1\n');
    await writeHomeFile('harness-bash', '.zshenv', 'export F2704_ZSHENV=1\n');
    await writeHomeFile('harness-bash', '.zshrc', 'export F2704_ZSHRC=1\n');
    try {
      const seen = await withWindow(
        'harness-bash',
        'ms-ac27',
        async () => ({
          exports: marked(
            await taskEnvironment('ms-ac27', 'harness-bash', 'ms-ac27'),
            'F2704_',
          ),
          notices: surfaceLines('ms-ac27', 'notice'),
          dialogs: surfaceLines('ms-ac27', 'failureDialog'),
        }),
        'harness-bash',
      );
      deepStrictEqual(seen, {
        exports: ['F2704_BASHRC', 'F2704_ZSHENV'],
        notices: [],
        dialogs: [],
      });
    } finally {
      await removeHomeFiles(
        'harness-bash',
        '.bash_profile',
        '.bashrc',
        '.zshenv',
        '.zshrc',
      );
    }
  });
});
