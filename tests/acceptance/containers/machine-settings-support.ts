/**
 * @fileoverview What the machine-settings rows of a dev container and of an attached container share (card #3990,
 * F-0506): the file names in the server-data folder, the markers beside them, and an image that carries its own settings.
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {editorProduct, variable} from '../windows/harness.ts';
import {docker} from './resolve-support.ts';

/** The setting whose entries every layer adds to. */
export const COPILOT = 'github.copilot.chat.codeGeneration.instructions';

/**
 * The entry every first write adds last to the Copilot instructions: the harness image's `PRETTY_NAME`, and the one tool
 * of the generated list its PATH holds (BusyBox's `wget`; the image has no git, curl, ssh, make, gcc, python3, node, npm
 * or docker).
 */
export const GENERATED = {
  text: 'This workspace runs in a dev container on Alpine Linux v3.22. Command-line tools on its PATH: wget.',
};

/** The server-data folder of the container's root user. */
export function dataFolder(): string {
  return `/root/${editorProduct().serverDataFolderName}`;
}

/** The machine settings file, in the server-data folder. */
export function settingsFile(): string {
  return `${dataFolder()}/data/Machine/settings.json`;
}

/** The marker that says the machine settings were written, beside the file. */
export function settingsMarker(): string {
  return `${dataFolder()}/data/Machine/.writeMachineSettingsMarker`;
}

/** The MCP configuration file, in the server-data folder. */
export function mcpFile(): string {
  return `${dataFolder()}/data/User/mcp.json`;
}

/** The marker that says the MCP configuration was written, in the Machine folder (F-0506 BR-2). */
export function mcpMarker(): string {
  return `${dataFolder()}/data/Machine/.writeMachineMCPConfigMarker`;
}

/** The `mcp` member of a `customizations.vscode` value, written through a key so that the lint rule on the short name is not met; a value not given writes none. */
export function mcpMember(
  mcpValue: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return mcpValue === undefined ? {} : Object.fromEntries([['mcp', mcpValue]]);
}

/**
 * An image of the run's own whose `devcontainer.metadata` label sets `settings` and, when given, an `mcp` value,
 * built from a Dockerfile in the folder, as a base image that bakes in a layer of its own; its tag comes back.
 */
export async function labelledImage(
  folder: string,
  settings: Readonly<Record<string, unknown>>,
  mcpValue?: Readonly<Record<string, unknown>>,
): Promise<string> {
  const context = path.join(folder, 'labelled-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
      `LABEL devcontainer.metadata='${JSON.stringify([
        {
          customizations: {
            vscode: {settings, ...mcpMember(mcpValue)},
          },
        },
      ])}'`,
      '',
    ].join('\n'),
  );
  const imageTag = `${variable('HARNESS_DEVCONTAINER_IMAGE')}-${path.basename(folder)}`;
  await docker('build', '--quiet', '--tag', imageTag, context);
  return imageTag;
}
