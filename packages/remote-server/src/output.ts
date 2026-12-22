/**
 * @fileoverview The package's output channel: the first look creates it, and every look after returns the same one.
 */

/** The package's output channel, as far as the rows that write to it read it. */
export interface LogChannel {
  appendLine(line: string): void;
}

/** Creates the output channel by name. */
export type ChannelCreator = (name: string) => LogChannel;

/** The package's output channel by name: the first look creates it through `create`, and every look after returns the same one. */
export function outputChannel(create: ChannelCreator): () => LogChannel {
  let channel: LogChannel | undefined;
  return () => {
    channel ??= create('Remote - Tunnels');
    return channel;
  };
}
