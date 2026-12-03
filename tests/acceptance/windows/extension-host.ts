/**
 * @fileoverview The Extension Development Host a window starts from its own launch configuration: the files that give a
 * folder one, and the start of it, which gives the new window once it shows its Dev Container indicator (F-0507).
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  nextEmptyWindow,
  startDebuggingIn,
  waitFor,
  windowState,
} from './harness.ts';
import {pageText, rememberDevelopmentHostPage, statusItem} from './renderer.ts';

/** The name of the launch configuration the files hold. */
export const EXTENSION_HOST_CONFIGURATION = 'Extension Development Host';

/**
 * The files of a folder whose launch configuration starts an Extension Development Host with no folder argument, on the
 * extension the folder holds, by path below the folder.
 */
export function extensionHostFiles(): Readonly<Record<string, string>> {
  return {
    '.vscode/launch.json': JSON.stringify({
      version: '0.2.0',
      configurations: [
        {
          name: EXTENSION_HOST_CONFIGURATION,
          type: 'extensionHost',
          request: 'launch',
          ['args']: ['--extensionDevelopmentPath=${workspaceFolder}'],
        },
      ],
    }),
    'package.json': JSON.stringify({
      name: 'extension-host-probe',
      version: '0.0.1',
      publisher: 'probe',
      engines: {vscode: '^1.80.0'},
      main: './extension.js',
      activationEvents: [],
    }),
    'extension.js': 'exports.activate = function () {};\n',
  };
}

/** Writes the files of {@link extensionHostFiles} into `folder` on the host. */
export function withExtensionHostLaunch(folder: string): void {
  for (const [relative, text] of Object.entries(extensionHostFiles())) {
    const file = path.join(folder, relative);
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, text);
  }
}

/** What the new window of an Extension Development Host shows once it is connected. */
export interface DevelopmentHost {
  /** The new window's name. */
  name: string;
  /** Whether the editor started the session. */
  started: boolean;
  remoteName: string | null;
  /** The text of its remote indicator. */
  indicator: string;
  /** The text of its page. */
  page: string;
}

/**
 * Has window `window` start its Extension Development Host configuration and gives the one new window it opens, once
 * that window shows a Dev Container indicator and the welcome of a window with no folder.
 */
export async function startedDevelopmentHost(
  window: string,
): Promise<DevelopmentHost> {
  let started = false;
  const name = await nextEmptyWindow(async () => {
    started = await startDebuggingIn(window, 0, EXTENSION_HOST_CONFIGURATION);
  });
  await rememberDevelopmentHostPage(name);
  await waitFor(
    `the Extension Development Host ${name} to show its Dev Container indicator and the welcome of a window with no folder`,
    async () =>
      (await statusItem(name, 'status.host')).text.startsWith(
        'Dev Container',
      ) && (await pageText(name)).includes('No Folder Opened'),
    180_000,
  );
  return {
    name,
    started,
    remoteName: (await windowState(name)).remoteName,
    indicator: (await statusItem(name, 'status.host')).text,
    page: await pageText(name),
  };
}
