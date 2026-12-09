/**
 * @fileoverview The payload of a dev-container authority: the lowercase hex of a JSON text that names the host folder,
 * the Docker context and the configuration file, and its reading back. A plain host path in hex is the legacy form.
 */
import { type DecodedTarget } from 'lib-authority';
import type { PinnedEngine } from '../engine/effective-engine.ts';
/** A `file` or `vscode-fileHost` URI as the editor writes it, in that member order. */
export interface SerializedUri {
    $mid: 1;
    fsPath?: string;
    external?: string;
    path: string;
    scheme: string;
}
/** What the editor's URI offers for the five members. */
interface UriParts {
    fsPath: string;
    path: string;
    scheme: string;
    toString(): string;
}
/** A folder opened in a container: the host folder, the engine it is pinned to if not the default, and the file. */
export interface DevContainerFolder extends PinnedEngine {
    kind: 'folder';
    hostPath: string;
    localDocker: boolean;
    configFile: SerializedUri;
}
/** A payload that is only a host path. */
export interface DevContainerLegacy {
    kind: 'legacy';
    hostPath: string;
}
/** What a payload names. */
export type DevContainerTarget = DevContainerFolder | DevContainerLegacy;
/** A payload that is not a target, and the step that refused it. */
export interface PayloadMalformed {
    malformed: 'hex' | 'json' | 'shape';
}
/** The five members of a URI in the order of the editor's own form, read without its `toJSON`. */
export declare function serializedUriOf(uri: UriParts): SerializedUri;
/** A payload's `settings` member for an engine, or nothing when it is the default. */
export declare function pinnedSettingsOf(engine: PinnedEngine): {
    settings: Record<string, string>;
} | Record<string, never>;
/** The payload of a target: its JSON text, members in a fixed order, as lowercase hex. */
export declare function devContainerPayloadOf(target: DevContainerFolder): string;
/** The engine of a payload: none, its members, or `false` for a `settings` member of the wrong shape. */
export declare function engineOf(settings: unknown): PinnedEngine | false;
/**
 * The folder target that a fresh Reopen would carry for the legacy host path `legacy`: the first of its configuration
 * `candidates`, which come in the order of the picker, with no Docker context; none when the folder has no configuration.
 */
export declare function folderTargetOf(legacy: DevContainerLegacy, candidates: ReadonlyArray<{
    file: string;
}>): DevContainerFolder | undefined;
/** The record a payload's JSON holds, none when the JSON is another kind of value; or the refusal at the step that failed. */
export declare function payloadRecordOf(payload: string): {
    record: Record<string, unknown> | undefined;
} | PayloadMalformed;
/** Reads a payload: a folder target, the legacy host path, or why it is neither. */
export declare function devContainerTargetOf(payload: string): DevContainerTarget | PayloadMalformed;
/** The folder a window's decoded target names, or none when it has no target yet or the target names no folder. */
export declare function decodedFolderOf(decoded: DecodedTarget | undefined): DevContainerFolder | undefined;
/** Where a dev container window's folder came from, as its payload names it. */
export interface ReopenOrigin {
    kind: 'local';
    /** The host folder the container was opened from. */
    folder: string;
    /** The host file the window's workspace file maps to, when it lies under the folder's mount. */
    workspaceFile?: string;
}
/**
 * The origin a dev container window can be reopened at, on the client `platform`: the payload's host folder, whatever
 * folder the window shows now, plus the host file the window's workspace file maps to when it lies under the folder's
 * mount. None for a window that isn't a dev container, or whose payload names no folder on this machine.
 */
export declare function windowOriginOf(authority: string | undefined, platform: string, workspaceFile?: string): ReopenOrigin | undefined;
/** The payload of a target: its JSON text, the `members` in the order given, as lowercase hex. */
export declare function memberPayloadOf<Target extends object>(target: Target, members: ReadonlyArray<keyof Target & string>): string;
export {};
