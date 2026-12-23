/**
 * @fileoverview The two things Add a Distro does outside the editor, as an acceptance run records them: the install
 * line typed into a terminal and the link opened outside the editor. With the file named by the environment variable
 * set, the terminal is made and shown as usual but is sent nothing, and the link opens nowhere; each step is a line of
 * the file instead. A run of a hosted machine must not install a distribution or open the Store.
 */

import type {InstallTerminal} from './add-distro.ts';

/** What Add a Distro does outside the editor. */
export interface InstallEffects {
  /** A new terminal named `name` of the user's default profile. */
  createTerminal(name: string): InstallTerminal;
  /** Opens `link` outside the editor. */
  openExternal(link: string): PromiseLike<unknown>;
}

/**
 * `effects`, or, when `env[variable]` names a file, the same effects with the install line and the link recorded in
 * that file by `append` (a line each: `create NAME`, `show`, `send TEXT`, `open LINK`) and not run.
 */
export function acceptanceInstallEffectsFor(
  env: Readonly<Record<string, string | undefined>>,
  variable: string,
  effects: InstallEffects,
  append: (file: string, text: string) => void,
): InstallEffects {
  const named = env[variable];
  if (named === undefined || named === '') {
    return effects;
  }
  const file: string = named;
  function record(line: string): void {
    append(file, `${line}\n`);
  }
  return {
    createTerminal: name => {
      record(`create ${name}`);
      const terminal = effects.createTerminal(name);
      return {
        show: () => {
          record('show');
          terminal.show();
        },
        sendText: text => {
          record(`send ${text}`);
        },
      };
    },
    openExternal: link => {
      record(`open ${link}`);
      return Promise.resolve(true);
    },
  };
}
