/**
 * @fileoverview The access pre-check of a clone, on the host before any Docker object: `git ls-remote` of the source,
 * with git's and ssh's questions through the askpass relay and never on a terminal. Its exit status alone decides.
 */
import type { AskpassRelay } from './askpass-relay.ts';
import type { CloneOrigin, CloneSource } from './clone-source.ts';
/** What the pre-check is made from. */
export interface PrecheckPorts {
    openRelay(): Promise<AskpassRelay>;
    /** Runs `git` with these arguments and added variables; gives its exit status, or `null` when it ended on a signal. */
    runGit(gitArguments: readonly string[], environment: Readonly<Record<string, string>>, cancellation: AbortSignal): Promise<number | null>;
}
/** How the pre-check ended. */
export type PrecheckOutcome = 'reachable' | 'unreachable' | 'cancelled';
/** Checks that `source` can be read, with the relay open for the run and closed after it. */
export declare function precheck(source: CloneSource, origin: CloneOrigin, ports: PrecheckPorts, cancellation: AbortSignal): Promise<PrecheckOutcome>;
