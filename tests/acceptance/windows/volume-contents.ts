/**
 * @fileoverview The five contents a volume is explored with (F-0504 AC-16, 7.E3), and the texts of a window's surfaces
 * a row reads after the exploration.
 */

import {docker} from './dev-containers-view.ts';
import {recentlyOpenedIn, variable} from './harness.ts';
import {notificationCentre, statusItem, windowTitle} from './renderer.ts';

/** The five contents of 7.E3, each as its kind and the shell script that fills the volume mounted at /v, in this order. */
export const VOLUME_CONTENTS: ReadonlyArray<readonly [string, string]> = [
  ['empty', 'true'],
  ['plain-files', 'echo text > /v/readme.txt'],
  [
    'malformed-root',
    'mkdir -p /v/.devcontainer && printf "{ \\"name\\": " > /v/.devcontainer/devcontainer.json',
  ],
  [
    'nested-valid',
    'mkdir -p /v/repo/.devcontainer && printf "{\\"image\\": \\"alpine\\"}" > /v/repo/.devcontainer/devcontainer.json',
  ],
  ['root-valid', 'printf "{\\"image\\": \\"alpine\\"}" > /v/devcontainer.json'],
];

/** Runs `script` in the run's dev container image with the volume `volume` mounted at /v. */
export async function fillVolume(
  volume: string,
  script: string,
): Promise<void> {
  await docker(
    'run',
    '--rm',
    '-v',
    `${volume}:/v`,
    variable('HARNESS_DEVCONTAINER_IMAGE'),
    'sh',
    '-c',
    script,
  );
}

/** The texts window `name` shows: its title, the text, accessible label and hover of its remote indicator, every notification, and the labels of Open Recent. */
export async function surfaceTexts(name: string): Promise<string[]> {
  const indicator = await statusItem(name, 'status.host');
  const recents = await recentlyOpenedIn(name);
  return [
    await windowTitle(name),
    indicator.text,
    indicator.ariaLabel,
    indicator.hover,
    ...(await notificationCentre(name)),
    ...recents.map(entry => entry.label ?? ''),
  ];
}
