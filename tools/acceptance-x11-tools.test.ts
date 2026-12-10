/**
 * @fileoverview The acceptance files that reach the X11 tools (`xdotool`, `xprop`, `xwininfo`, `wmctrl`): the Windows and
 * macOS runs have no X11 display, so a row that drives one runs on the Linux launches only (#2831,
 * `reading-2831-native-dialog-linux`). The rows pin the files that spawn the tools, the files that import the display
 * driver, and the guard of the one row the Windows and macOS runs reach, so a new consumer fails here until it is
 * scoped.
 */

import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {REPOSITORY_ROOT} from './repository.ts';

/** The folder of the acceptance files, by the path the rows name. */
const ACCEPTANCE = path.join(REPOSITORY_ROOT, 'tests', 'acceptance');

/** Every TypeScript file below `folder`, as a path from the acceptance folder, sorted. */
function filesBelow(folder: string): string[] {
  return readdirSync(folder, {withFileTypes: true})
    .filter(
      entry => !entry.name.startsWith('.') && entry.name !== 'node_modules',
    )
    .flatMap(entry =>
      entry.isDirectory()
        ? filesBelow(path.join(folder, entry.name))
        : entry.name.endsWith('.ts')
          ? [path.relative(ACCEPTANCE, path.join(folder, entry.name))]
          : [],
    )
    .sort();
}

/** The acceptance files whose text matches `pattern`, but for `own`. */
function matching(pattern: RegExp, own: readonly string[]): string[] {
  return filesBelow(ACCEPTANCE).filter(
    file =>
      !own.includes(file) &&
      pattern.test(readFileSync(path.join(ACCEPTANCE, file), 'utf8')),
  );
}

/** The files of the display driver itself and its own rows. */
const DRIVER = [
  path.join('windows', 'display.ts'),
  path.join('windows', 'display.test.ts'),
];

describe('the acceptance files that reach the X11 tools (#2831)', () => {
  it('#2831: only the display driver spawns an X11 tool', () => {
    deepStrictEqual(
      matching(/'(xdotool|xprop|xwininfo|wmctrl)'/, [
        path.join('windows', 'display.test.ts'),
      ]),
      [path.join('windows', 'display.ts')],
    );
  });

  it('#2831: outside the harness’s own windows folder, the display driver is imported by the trust gate’s chooser answer, the ssh-core help commands and the ssh-core new-window rows alone', () => {
    deepStrictEqual(
      matching(/from '(\.\.?\/)+(windows\/)?display\.ts'/, DRIVER).filter(
        file => !file.startsWith(`windows${path.sep}`),
      ),
      [
        path.join('containers-trust', 'native-folder-dialog.ts'),
        path.join('ssh-core', 'connect-new-window.test.ts'),
        path.join('ssh-core', 'help-commands.test.ts'),
      ],
    );
  });

  it('#2831: the one row the Windows and macOS runs reach that answers the native chooser runs on Linux only', () => {
    const text = readFileSync(
      path.join(ACCEPTANCE, 'containers-trust', 'gate.test.ts'),
      'utf8',
    );
    const rowText = text.slice(text.indexOf('(c123-native-dialog)'));
    deepStrictEqual(
      [
        matching(/answerNativeFolderDialog/, [
          path.join('containers-trust', 'native-folder-dialog.ts'),
        ]),
        /^[^]*?async function \(\) \{\s*\/\/[^\n]*\n\s*if \(process\.platform !== 'linux'\) \{\s*this\.skip\(\);/.test(
          rowText.slice(0, rowText.indexOf('await setUserSetting') + 20),
        ),
      ],
      [[path.join('containers-trust', 'gate.test.ts')], true],
    );
  });
});
