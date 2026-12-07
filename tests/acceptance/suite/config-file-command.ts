/**
 * @fileoverview What the SSH configuration file rows of F-2203 share, in the two suites that run them: the activation
 * check, the config file setting, the setting that puts itself back, and the BR-6 template as the editor renders it.
 */

import * as vscode from 'vscode';

/** The commands the editor knows, after Remote - SSH has activated. */
export async function commandsAfterActivation(): Promise<string[]> {
  await vscode.extensions.getExtension('remote-oss.remote-ssh')?.activate();
  return vscode.commands.getCommands(true);
}

/** The value the harness launched this window with, restored at the end of a row that changes it. */
export const HARNESS_CONFIG = process.env.HARNESS_SSH_CONFIG ?? '';

/** Sets `remote.SSH.configFile` in the user settings to `value`, `''` for unset. */
export async function configFileSetting(value: string): Promise<void> {
  await vscode.workspace
    .getConfiguration('remote.SSH')
    .update('configFile', value, vscode.ConfigurationTarget.Global);
}

/** Sets one editor setting, and puts it back when `done` settles. */
export async function editorSetting(
  name: string,
  value: string | number | boolean,
  done: () => Promise<void>,
): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('editor');
  const original = configuration.get(name);
  await configuration.update(name, value, vscode.ConfigurationTarget.Global);
  try {
    await done();
  } finally {
    await configuration.update(
      name,
      original,
      vscode.ConfigurationTarget.Global,
    );
  }
}

/** The BR-6 template as the editor renders it with `editor.insertSpaces: true` and `editor.tabSize: 4`. */
export const TEMPLATE = [
  '# Read more about SSH config files: https://linux.die.net/man/5/ssh_config',
  'Host alias',
  '    HostName hostname',
  '    User user',
].join('\n');
