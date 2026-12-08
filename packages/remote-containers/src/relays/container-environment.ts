/**
 * @fileoverview The environment variables a configuration sets for its container, which the relays read to leave out
 * what the configuration names for itself.
 */

/** The environment variables a configuration sets for its container, by name. */
export type ContainerEnvironment = Readonly<Record<string, unknown>>;
