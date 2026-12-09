import type { Executable } from './executable.ts';
/** What one query to the engine came to: it ran, or it could not be spawned. */
export type QueryResult = {
    kind: 'ran';
    status: number | undefined;
    stdout: string;
    stderr: string;
    /** Whether the check's own timer ended the query. */
    timedOut: boolean;
} | {
    kind: 'failed';
    detail: string;
};
/** How the first check ended. */
export type FirstCheckOutcome = 'passed' | 'notFound' | 'permission' | 'tooOld' | 'engineError' | 'sshDenied' | 'sshTooMany';
/** The detail of a failed second check: the text id of the dialog's reason. */
type SecondCheckFailure = 'S339' | 'S104' | 'S144';
/** How the second check ended. */
export type SecondCheckOutcome = {
    kind: 'passed';
} | {
    kind: 'failed';
    detail: SecondCheckFailure;
};
/**
 * Classifies the first check from its queries in the order they ran: the client version, then the structured
 * version. Only the stderr of a failing query is read; the API version of the structured reply decides `tooOld`. Over an
 * `ssh://` endpoint (`overSsh`) the stderr is read as the text of `ssh`.
 */
export declare function firstCheckOutcomeOf(executable: Executable, queries: readonly QueryResult[], overSsh?: boolean): FirstCheckOutcome;
/** Classifies the second check, which runs the full version query once inside the resolve. */
export declare function secondCheckOutcomeOf(executable: Executable, query: QueryResult): SecondCheckOutcome;
export {};
