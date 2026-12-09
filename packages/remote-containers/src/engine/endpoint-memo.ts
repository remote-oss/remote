/**
 * @fileoverview The address the Docker CLI talks to, kept for a short while: every `docker` process of a window asks
 * where it will connect before it starts, and the answer comes from the CLI's own context commands, which are too many
 * to run before each process. The answer is kept while the engine settings that give it are the same.
 */

/** How long an address is kept, in milliseconds. */
export const ENDPOINT_LIFE_MILLISECONDS = 5000;

/** What the memo needs of its surroundings. */
export interface EndpointMemoPorts {
  /** Reads the address now; none when it can't be read. */
  read(cancellation: AbortSignal): Promise<string | undefined>;
  /** What the address depends on, outside the CLI's configuration: the engine settings as text. */
  settings(): string;
  clock(): number;
}

/** The reader of the address that keeps what it read; an unreadable address is read again next time. */
export function memoizedEndpoint(
  ports: EndpointMemoPorts,
): (cancellation: AbortSignal) => Promise<string | undefined> {
  let kept: {address: string; settings: string; readAt: number} | undefined;
  return async cancellation => {
    const settings = ports.settings();
    const now = ports.clock();
    if (
      kept?.settings === settings &&
      now - kept.readAt < ENDPOINT_LIFE_MILLISECONDS
    ) {
      return kept.address;
    }
    const address = await ports.read(cancellation);
    kept = address === undefined ? undefined : {address, settings, readAt: now};
    return address;
  };
}
