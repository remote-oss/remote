import {RuleTester} from 'eslint';
import tseslint from 'typescript-eslint';
import {windowsFormsPlugin} from './windows-forms.ts';

const ruleTester = new RuleTester({languageOptions: {parser: tseslint.parser}});
const {rules} = windowsFormsPlugin;
const EXCUSED = '// windows-form: the folder is read inside the container';

ruleTester.run('client-path', rules['client-path'], {
  valid: [
    {code: "path.posix.join('/workspaces/proj', 'sub');"},
    {code: "path.join(root, 'sub');"},
    {code: "path.join('/tmp/run', 'sub');"},
    {code: `${EXCUSED}\npath.join('/workspaces/proj', 'sub');`},
    {code: `path.join('/workspaces/proj', 'sub'); ${EXCUSED}`},
  ],
  invalid: [
    {
      code: "path.join('/workspaces/proj', 'sub');",
      errors: [{messageId: 'engine'}],
    },
    {
      code: 'path.basename(`/home/vscode/${name}`);',
      errors: [{messageId: 'engine'}],
    },
    {
      code: "// windows-form: short\npath.dirname('/usr/lib/x');",
      errors: [{messageId: 'engine'}],
    },
  ],
});

ruleTester.run('command-script', rules['command-script'], {
  valid: [
    {code: "spawn('docker', ['ps']);"},
    {code: "spawn('npm', ['ci'], {shell: true});"},
    {code: "spawn('npm.cmd', ['ci']);"},
    {code: "spawn(program, ['ci']);"},
    {code: `${EXCUSED}\nexecFile('pnpm', ['i']);`},
  ],
  invalid: [
    {code: "spawn('npm', ['ci']);", errors: [{messageId: 'script'}]},
    {
      code: "cp.execFileSync('pnpm', ['i'], {cwd: '.'});",
      errors: [{messageId: 'script'}],
    },
    {
      code: "spawnSync('codium', ['--version']);",
      errors: [{messageId: 'script'}],
    },
  ],
});

ruleTester.run('button-order', rules['button-order'], {
  valid: [
    {code: "deepStrictEqual([...dialog.buttons].sort(), ['Cancel', 'Retry']);"},
    {code: "deepStrictEqual(dialog.buttons, ['Retry']);"},
    {
      code: "deepStrictEqual([...dialog.buttons].sort(), ['Cancel', 'Retry'].toSorted());",
    },
    {
      code: "deepStrictEqual(dialog.buttons, coreButtons(['Cancel', 'Retry']));",
    },
    {
      code: "deepStrictEqual(line.buttons, recordedButtons(['Close Remote', 'Retry', 'More Actions...']));",
    },
    {
      code: "deepStrictEqual([line?.question, line?.buttons], ['Close Remote', recordedButtons(['Retry', 'More Actions...'])]);",
    },
    {code: "const buttons = ['Cancel', 'Retry'];"},
    {code: "deepStrictEqual(names, ['Cancel', 'Something']);"},
    {code: `${EXCUSED}\ndeepStrictEqual(dialog.buttons, ['Cancel', 'Retry']);`},
  ],
  invalid: [
    {
      code: "deepStrictEqual(dialog.buttons, ['Cancel', 'Retry']);",
      errors: [{messageId: 'order'}],
    },
    {
      code: "deepStrictEqual(dialog.buttons, other(['Cancel', 'Retry']));",
      errors: [{messageId: 'order'}],
    },
    {
      code: "deepStrictEqual({buttons: shown}, {buttons: ['Close Remote', 'Retry', 'More Actions...']});",
      errors: [{messageId: 'order'}],
    },
    {
      code: "deepStrictEqual(line.buttons, ['Close Remote', 'Retry', 'More Actions...']);",
      errors: [{messageId: 'order'}],
    },
    {
      code: "deepStrictEqual(line.buttons, recordedButtons(shown, ['Close Remote', 'Retry']));",
      errors: [{messageId: 'order'}],
    },
    {
      code: "const shown = [...dialog.buttons].sort();\ndeepStrictEqual(shown, ['Cancel', 'Retry']);",
      errors: [{messageId: 'order'}],
    },
  ],
});

ruleTester.run('host-path', rules['host-path'], {
  valid: [
    {
      code:
        "readFileSync('/etc/os-release');" +
        ' // windows-form: read inside the host container',
    },
    {code: "spawn('docker', ['exec', 'x', '/bin/sh']);"},
    {code: "it('C:\\\\ drives', () => {});"},
    {code: "const shell = '/bin/sh';"},
    {code: `${EXCUSED}\nconst drive = 'C:\\\\Users\\\\me';`},
  ],
  invalid: [
    {
      code: "const drive = 'C:\\\\Users\\\\me';",
      errors: [{messageId: 'drive'}],
    },
    {code: "existsSync('/usr/bin/curl');", errors: [{messageId: 'system'}]},
    {
      code: "spawnSync('/bin/sh', ['-c', 'x']);",
      errors: [{messageId: 'system'}],
    },
  ],
});

ruleTester.run('exception-reason', rules['exception-reason'], {
  valid: [{code: `${EXCUSED}\nx();`}, {code: '// a comment\nx();'}],
  invalid: [
    {code: '// windows-form: ok\nx();', errors: [{messageId: 'reason'}]},
    {code: '// windows-form:\nx();', errors: [{messageId: 'reason'}]},
  ],
});
