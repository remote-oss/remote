/**
 * @fileoverview The Docker Compose a configuration runs with: the `compose` plugin of the Docker CLI first, and only
 * when it does not answer the program `dev.containers.dockerComposePath` names. Resolved again at every call, so that
 * a fix of the setting or an install needs no restart.
 */
import type { Logger } from 'lib-log';
import type { EngineHost } from './engine-host.ts';
/** How Compose is reached, or why it is not. */
export type ComposeRoute = 
/** The Docker CLI's plugin answers `compose version`. */
{
    kind: 'plugin';
}
/** The program of the setting answers; `dashAndUnderscore` is false for a version below 1.21. */
 | {
    kind: 'standalone';
    file: string;
    dashAndUnderscore: boolean;
}
/** Neither route found a program; `written` is the setting's value, `byDefault` whether it names the default. */
 | {
    kind: 'missing';
    written: string;
    byDefault: boolean;
}
/** The setting's program exists but cannot run, or fails every call. */
 | {
    kind: 'broken';
    written: string;
};
/** What resolving needs. */
export interface ComposeRoutePorts {
    /** The engine at the Docker program, when the Docker path names one. */
    docker: EngineHost | undefined;
    /** The program for a file. */
    engineFor(file: string): EngineHost;
    /** `dev.containers.dockerComposePath` as the editor reports it now. */
    composePath(): unknown;
    /** The folder a relative path is resolved against. */
    base: string | undefined;
    /** The platform the Compose program runs on, which reads a relative path that has no folder to resolve against. */
    platform: string;
    logger: Logger;
}
/** Resolves the Compose to use. */
export declare function composeRouteOf(ports: ComposeRoutePorts, cancellation: AbortSignal): Promise<ComposeRoute>;
