/**
 * @fileoverview The address the Docker CLI talks to, kept for a short while: every `docker` process of a window asks
 * where it will connect before it starts, and the answer takes two of the CLI's own context commands, which are too
 * many to run before each process. The address is kept while the key it was read under is the same: the engine
 * settings and the current context's name, so a `docker context use` is followed at once.
 */

/** How long an address is kept, in milliseconds. */
export const ENDPOINT_LIFE_MILLISECONDS = 5000;

/** What the memo needs of its surroundings. */
export interface EndpointMemoPorts {
  /** Reads the address now; none when it can't be read. */
  read(cancellation: AbortSignal): Promise<string | undefined>;
  /** What the address depends on: the engine settings and the current context; none when it can't be read. */
  key(cancellation: AbortSignal): Promise<string | undefined>;
  clock(): number;
}

/** The memo over `ports`; an address without a readable key, or an unreadable one, is read again next time. */
export function memoizedEndpoint(
  ports: EndpointMemoPorts,
): (cancellation: AbortSignal) => Promise<string | undefined> {
  let kept: {address: string; key: string; readAt: number} | undefined;
  return async cancellation => {
    const key = await ports.key(cancellation);
    const now = ports.clock();
    if (
      key !== undefined &&
      kept?.key === key &&
      now - kept.readAt < ENDPOINT_LIFE_MILLISECONDS
    ) {
      return kept.address;
    }
    const address = await ports.read(cancellation);
    kept =
      key === undefined || address === undefined
        ? undefined
        : {address, key, readAt: now};
    return address;
  };
}
