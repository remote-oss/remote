/**
 * The API version the engine reports in the reply of `docker version --format '{{json .}}'`: `Server.ApiVersion`,
 * when it has the form `<digits>.<digits>`. The client's version and both product versions are never read.
 */
export declare function serverApiOf(stdout: string): string | undefined;
/**
 * Whether a reply that parses as a JSON object has no `Server` member at all, as the reply of an engine that has no
 * server to name does (Podman's `podman version`): the API check then has nothing to check. A reply with a `Server`,
 * whatever its API version, and text that is no JSON object are not this case.
 */
export declare function apiCheckSkipped(stdout: string): boolean;
/** Whether an API version is known and older than the minimum, compared as numbers. */
export declare function isBelowMinimum(apiVersion: string | undefined): boolean;
