/**
 * @fileoverview The effective engine: the one place that turns the engine settings, the editor's environment and the
 * current Docker context into the variables that pick the engine a `docker` process talks to. Everything that spawns
 * `docker` is given the result and never reads the settings itself.
 */
import type { EngineHost } from './engine-host.ts';
/** The variables that pick an engine, with their values. */
export type EngineEnvironment = Readonly<Record<string, string>>;
/** What the resolution reads: the five engine settings as the editor holds them, and the editor's environment. */
export interface EngineSources {
    containersEnvironment: unknown;
    dockerEnvironment: unknown;
    dockerHost: unknown;
    certPath: unknown;
    tlsVerify: unknown;
    processEnvironment: Readonly<Record<string, string | undefined>>;
}
/** The engine a connection is pinned to, as a payload holds it. */
export interface PinnedEngine {
    context?: string;
    host?: string;
    certPath?: string;
    tlsVerify?: string;
    /** The registered name of the WSL distro whose engine the window uses; none for the local engine. */
    wslDistro?: string;
}
/**
 * The variables that pick the engine. Each comes from the first of `containers.environment`, `docker.environment`,
 * the `docker.host`, `docker.certPath` and `docker.tlsVerify` settings, and the editor's environment that holds it.
 * A host wins over a context whatever their sources, and a context brings its own certificates.
 */
export declare function engineEnvironment(sources: EngineSources): EngineEnvironment;
/** `environment` with the current context as `DOCKER_CONTEXT` when it picks nothing else. */
export declare function withAmbientContext(environment: EngineEnvironment, ambientContext: string | undefined): EngineEnvironment;
/**
 * What names the effective engine of a local window, as one text that is equal exactly when the engine is the same.
 * A host or a context from a setting or the editor's environment names it alone, so `docker context use` changes
 * nothing; with none, it is the current context and its endpoint, or `noContexts` for an engine without contexts.
 */
export declare function engineKeyOf(environment: EngineEnvironment, ambient: {
    context: string | undefined;
    endpoint: string;
} | 'noContexts'): string;
/** The members of a payload for `environment`. */
export declare function pinnedEngineOf(environment: EngineEnvironment): PinnedEngine;
/** The variables of a payload's engine. */
export declare function environmentOfPinned(pinned: PinnedEngine): EngineEnvironment;
/** What a window's title says of the engine: the host if one is pinned, else the context; none for the default. */
export declare function engineLabelOf(pinned: PinnedEngine): string | undefined;
/** The engine whose every call has `environment` in front of the environment the caller gives. */
export declare function withEnvironment(engine: EngineHost, environment: () => EngineEnvironment): EngineHost;
