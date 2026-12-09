/**
 * @fileoverview Clone Repository in Container Volume, before the reload: the trust confirmation once per profile, the
 * engine check, the source the user gives, the access pre-check on the host, the record that the source was typed,
 * and the reload of the same window into the volume payload. Nothing here creates a Docker object; the reloaded window's resolve does.
 */
import type { Logger } from 'lib-log';
import type { PinnedEngine } from '../engine/effective-engine.ts';
import type { Translate } from '../surfaces/engine-dialogs.ts';
import { type CloneOrigin, type CloneSource } from './clone-source.ts';
import type { PrecheckOutcome } from './precheck.ts';
import { type PickedRepository } from './source-pick.ts';
import { type DevContainerVolume } from './volume-payload.ts';
/** The user's answer to the trust confirmation. */
export type CloneTrustAnswer = 'gotIt' | 'cancel' | 'learnMore';
/** The clone's trust confirmation: what the profile accepted, the dialog, its record, and our page about it. */
export interface CloneTrustPorts {
    /** Whether the confirmation was accepted in this profile already. */
    accepted(): boolean;
    /** Shows the confirmation; Escape is `cancel`. */
    confirm(): Promise<CloneTrustAnswer>;
    remember(): Promise<void>;
    /** Opens our page about cloning what you trust. */
    learnMore(): void;
    /** Takes the record that the exact address `address` was picked from the table of samples, once: whether there was one. */
    takeSample(address: string): Promise<boolean>;
}
/** What the command needs of the editor and the engine. */
export interface CloneCommandPorts {
    trust: CloneTrustPorts;
    /** The engine check, which shows its own dialog when the engine isn't ready. */
    engineReady(): Promise<boolean>;
    /** The source the user gives: the text typed, the GitHub row, or nothing when the pick was dismissed. */
    pickSource(): Promise<{
        kind: 'typed';
        text: string;
    } | {
        kind: 'github';
    } | undefined>;
    /** Picks a repository on GitHub, and its branch, through the editor's own remote sources; nothing when left. */
    pickGithub(): Promise<PickedRepository | undefined>;
    precheck(source: CloneSource, origin: CloneOrigin, cancellation: AbortSignal): Promise<PrecheckOutcome>;
    /** The modal error that names the repository that can't be read. */
    cannotAccess(repository: string): Promise<void>;
    /** The repository the window's own volume was cloned from, when the window is a volume workspace. */
    currentRepository(): string | undefined;
    /** The engine the window is pinned to, which the payload carries. */
    engine(): PinnedEngine;
    /**
     * The file of the host that a clone of `url` with no configuration of its own builds from, under the user's
     * `repositoryConfigurationPaths`; none when no root holds one.
     */
    externalConfiguration(url: string): Promise<string | undefined>;
    /** Makes the recovery notice show again for the volume `volumeName`. */
    clearRecoveryNotice(volumeName: string): Promise<void>;
    /** The outer hop of the window that the clone opens, as the authority writes it after `@`: the SSH host's, or none. */
    outerHop(): string | undefined;
    /** Records that the source of `payload` was typed, for the resolve after the reload. */
    recordTyped(payload: string): Promise<void>;
    /** Records that the exact address `address` was picked from the table of samples, for the resolve after the reload. */
    recordSample(address: string): Promise<void>;
    /** Reloads this window on `uri`; core asks to save an untitled workspace first, and its Cancel drops the clone. */
    reload(uri: string): Promise<void>;
    logger: Logger;
}
/** The profile's record that the clone's trust confirmation was accepted (a key of ours). */
export declare const CLONE_TRUST_KEY = "remote-oss.remote-containers.cloneTrustAccepted";
/** Our page about cloning only what you trust, which the confirmation's Learn More opens. */
export declare const CLONE_TRUST_PAGE = "https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#only-clone-what-you-trust";
/** The volume payload of a source: a unique volume, named when the clone runs. */
export declare function uniqueVolumeTargetOf(source: CloneSource, engine: PinnedEngine, externalConfiguration?: string): DevContainerVolume;
/** The URI of a volume target's window: its folder under `/workspaces`, in the authority of the outer hop `outerHop` when there is one. */
export declare function volumeWindowUriOf(target: DevContainerVolume, outerHop?: string): string;
/** What the confirmation's dialog needs of the editor. */
export interface CloneConfirmationPorts {
    /** Shows the modal warning with its detail and the buttons; the one chosen, or none for core's Cancel or Escape. */
    show(message: string, detail: string, buttons: readonly string[]): PromiseLike<string | undefined>;
    translate: Translate;
}
/**
 * Shows the confirmation and gives the answer. The buttons are registered Got It first: on Linux and macOS core puts the
 * first one last and primary, beside its own Cancel, and on Windows first, so the dialog reads "Learn More | Cancel |
 * Got It" with Got It primary on the first two and "Got It | Learn More | Cancel" on Windows.
 */
export declare function cloneTrustAnswerOf(ports: CloneConfirmationPorts): Promise<CloneTrustAnswer>;
/**
 * Whether the confirmation lets the clone go on, asking it the first time in the profile. A clone whose source the
 * command took from the user, typed, was asked before its reload.
 */
export declare function cloneConsented(trust: CloneTrustPorts): Promise<boolean>;
/**
 * Whether the resolve of a window cloning `repositoryPath` may go on: the address is read as a link's is, and one the
 * command recorded as picked from the table of samples, once, needs no confirmation; any other asks as the profile's
 * record says. Nothing in the window's authority stands for the record.
 */
export declare function resolveConsented(trust: CloneTrustPorts, repositoryPath: string): Promise<boolean>;
/**
 * Runs the command once, up to the reload; every way it ends before then leaves the window as it was. A `link` is a
 * source the extension was handed, such as the remote of a repository: it is read as a link, not as the user's own
 * input, and nothing is asked for it.
 */
export declare function cloneInUniqueVolume(ports: CloneCommandPorts, cancellation: AbortSignal, link?: string): Promise<void>;
/**
 * Clones the repository an "Open in Dev Containers" link names, up to the reload. The engine and the repository are
 * checked before the confirmation, so a link that can't be cloned shows S052 alone; nothing is picked or recorded. A
 * link that names its repository more than once stops after the confirmation, with one line logged and nothing opened.
 */
export declare function cloneFromLink(ports: CloneCommandPorts, link: string, repeated: boolean, cancellation: AbortSignal): Promise<void>;
/**
 * Clones the sample repository at `address`, which the extension's own table names, up to the reload: it is read as a
 * link, and nothing is asked for it, neither the trust confirmation nor the access check. The address is recorded as
 * picked from the table, once, so that the window's resolve asks no confirmation either. A window that is the clone of this
 * repository already is left as it is.
 */
export declare function cloneSample(ports: CloneCommandPorts, address: string): Promise<void>;
