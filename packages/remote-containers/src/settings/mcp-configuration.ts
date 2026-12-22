/**
 * @fileoverview The container's MCP configuration file: the merged `customizations.vscode.mcp` written once for each
 * server-data folder, gated by its own marker in the `Machine` folder although its target lives in `User`, with the
 * file first and the marker second, so an interrupted write tries again.
 */

import {type HostChannel} from 'lib-host';
import {
  type MachineSettingsWrite,
  readMarkedFile,
  writeFileOver,
} from './machine-settings.ts';

/** The MCP configuration file, in the server's data folder as the editor's server reads it. */
function mcpConfigurationFileOf(dataFolder: string): string {
  return `${dataFolder}/data/User/mcp.json`;
}

/** The marker in the data folder whose presence says the MCP configuration was told there once, so never again. */
function mcpConfigurationMarkerOf(dataFolder: string): string {
  return `${dataFolder}/data/Machine/.writeMachineMCPConfigMarker`;
}

/**
 * Writes the merged MCP configuration `configuration` to the container's `User/mcp.json` once for the folder
 * `dataFolder`: a folder whose marker is there is left as it is; otherwise a file that is missing or empty is written
 * with `configuration`'s tab-indented text when it holds at least one key, and then the marker is created whatever
 * the configuration holds, so one without MCP leaves the marker alone. A file already there is kept. A failure
 * creates no marker, so the next connect tries again.
 */
export async function writeMcpConfiguration(
  channel: HostChannel,
  dataFolder: string,
  configuration: Record<string, unknown>,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const file = mcpConfigurationFileOf(dataFolder);
  const marker = mcpConfigurationMarkerOf(dataFolder);
  const current = await readMarkedFile(channel, file, marker, cancellation);
  if (current.kind !== 'read') {
    return current.kind === 'marked' ? {kind: 'unchanged'} : current;
  }
  const written =
    Object.keys(configuration).length > 0 && current.text === ''
      ? await writeFileOver(
          channel,
          file,
          JSON.stringify(configuration, null, '\t'),
          'MCP configuration not written',
          cancellation,
        )
      : ({kind: 'unchanged'} as const);
  if (written.kind === 'failed') {
    return written;
  }
  const marked = await writeFileOver(
    channel,
    marker,
    '',
    'MCP marker not created',
    cancellation,
  );
  if (marked.kind === 'failed') {
    return marked;
  }
  return written.kind === 'written' ? {kind: 'written'} : {kind: 'unchanged'};
}
